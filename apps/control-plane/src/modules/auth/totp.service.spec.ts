import 'reflect-metadata';
import * as OTPAuth from 'otpauth';
import { describe, expect, it } from 'vitest';
import type { Env } from '../../config/env.js';
import type { PrismaService } from '../../db/prisma.service.js';
import { encryptSecret } from './auth-crypto.js';
import { TotpService } from './totp.service.js';

const KEY = Buffer.alloc(32, 5).toString('base64');
const env = { authEncryptionKey: KEY } as Env;
const NOW = 1_800_000_000_000; // fixed timestamp for deterministic codes

function codeFor(base32: string, now = NOW): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(base32),
  });
  return totp.generate({ timestamp: now });
}

interface Cred { operatorId: string; secretEncrypted: string; lastUsedStep: number | null }

function fakePrisma(cred: Cred | null): { service: PrismaService; cred: Cred | null } {
  const state = { cred };
  const delegate = {
    findUnique: ({ where }: { where: { operatorId: string } }) =>
      Promise.resolve(state.cred && state.cred.operatorId === where.operatorId ? state.cred : null),
    update: ({ data }: { data: { lastUsedStep: number } }) => {
      if (state.cred) state.cred.lastUsedStep = data.lastUsedStep;
      return Promise.resolve(state.cred);
    },
  };
  return { service: { client: { totpCredential: delegate } } as unknown as PrismaService, get cred() { return state.cred } };
}

describe('TotpService', () => {
  it('generates a secret + otpauth URI and encrypts the secret distinctly', () => {
    const svc = new TotpService(fakePrisma(null).service, env);
    const { secret, otpauthUri } = svc.generateSecret('op@example.com');
    expect(otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    expect(svc.encrypt(secret)).not.toContain(secret);
  });

  it('verifies a correct code and rejects a wrong one', () => {
    const svc = new TotpService(fakePrisma(null).service, env);
    const { secret } = svc.generateSecret('op@example.com');
    expect(svc.verifyCode(secret, codeFor(secret), NOW)).not.toBeNull();
    expect(svc.verifyCode(secret, '000000', NOW)).toBeNull();
  });

  it('accepts the operator code then rejects its replay (same step)', async () => {
    const svc = new TotpService(fakePrisma(null).service, env);
    const { secret } = svc.generateSecret('op@example.com');
    const fake = fakePrisma({ operatorId: 'op_1', secretEncrypted: encryptSecret(secret, KEY), lastUsedStep: null });
    const svc2 = new TotpService(fake.service, env);
    const code = codeFor(secret);
    expect(await svc2.verifyForOperator('op_1', code, NOW)).toBe(true);
    // replay of the same code/step is rejected
    expect(await svc2.verifyForOperator('op_1', code, NOW)).toBe(false);
  });

  it('returns false when the operator has no TOTP credential', async () => {
    const svc = new TotpService(fakePrisma(null).service, env);
    expect(await svc.verifyForOperator('op_1', '123456', NOW)).toBe(false);
  });
});
