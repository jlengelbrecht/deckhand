import 'reflect-metadata';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';
import { TotpService } from './totp.service.js';
import { WebAuthnService } from './webauthn.service.js';

interface State {
  operator: { id: string; email: string } | null;
  passkeys: number;
  totp: { confirmedAt: Date | null } | null;
}

function deps(init: Partial<State> = {}) {
  const state: State = { operator: init.operator ?? null, passkeys: init.passkeys ?? 0, totp: init.totp ?? null };
  const createOperator = ({ data }: { data: { id: string; email: string } }) => {
    state.operator = { id: data.id, email: data.email };
    return Promise.resolve(state.operator);
  };
  const prisma = {
    client: {
      operator: {
        findFirst: () => Promise.resolve(state.operator),
        count: () => Promise.resolve(state.operator ? 1 : 0),
        create: createOperator,
      },
      webAuthnCredential: {
        count: () => Promise.resolve(state.passkeys),
        create: () => { state.passkeys += 1; return Promise.resolve({}); },
      },
      totpCredential: {
        findUnique: () => Promise.resolve(state.totp),
        upsert: () => { state.totp = { confirmedAt: null }; return Promise.resolve(state.totp); },
        update: ({ data }: { data: { confirmedAt?: Date } }) => {
          if (state.totp && data.confirmedAt) state.totp.confirmedAt = data.confirmedAt;
          return Promise.resolve(state.totp);
        },
      },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          operator: { count: () => Promise.resolve(state.operator ? 1 : 0), create: createOperator },
          webAuthnCredential: { create: () => { state.passkeys += 1; return Promise.resolve({}); } },
        }),
    },
  };
  const webauthn = {
    beginRegistration: vi.fn(() => Promise.resolve({ options: { challenge: 'c' }, challengeId: 'ch' })),
    finishRegistration: vi.fn(() => Promise.resolve({ credentialId: 'cred', publicKey: 'pk', counter: 0, transports: [] })),
    beginAuthentication: vi.fn(() => Promise.resolve({ options: { challenge: 'c' }, challengeId: 'ch' })),
    finishAuthentication: vi.fn(() => Promise.resolve({ operatorId: state.operator?.id ?? 'op_x' })),
  };
  const totp = {
    generateSecret: vi.fn(() => ({ secret: 'S', otpauthUri: 'otpauth://x' })),
    encrypt: vi.fn(() => 'enc'),
    verifyForOperator: vi.fn(() => Promise.resolve(true)),
  };
  const sessions = {
    create: vi.fn(() => Promise.resolve('sess-secret')),
    validate: vi.fn(() => Promise.resolve({ operatorId: state.operator?.id ?? 'op_x' })),
    revoke: vi.fn(() => Promise.resolve()),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const svc = new AuthService(
    prisma as unknown as PrismaService,
    webauthn as unknown as WebAuthnService,
    totp as unknown as TotpService,
    sessions as unknown as SessionService,
    audit as unknown as AuditService,
  );
  return { svc, state, webauthn, totp, sessions, audit };
}

describe('AuthService', () => {
  it('reports setup-required on a fresh deployment', async () => {
    const { svc } = deps();
    expect(await svc.getState(undefined)).toEqual({ authenticated: false, setupRequired: true, operator: null });
  });

  it('reports authenticated + complete when set up with a valid session', async () => {
    const { svc } = deps({ operator: { id: 'op_1', email: 'a@b.com' }, passkeys: 1, totp: { confirmedAt: new Date() } });
    const state = await svc.getState('sess-secret');
    expect(state.authenticated).toBe(true);
    expect(state.setupRequired).toBe(false);
    expect(state.operator).toEqual({ id: 'op_1', email: 'a@b.com' });
  });

  it('hides operator identity from an unauthenticated caller', async () => {
    const { svc, sessions } = deps({ operator: { id: 'op_1', email: 'a@b.com' }, passkeys: 1, totp: { confirmedAt: new Date() } });
    sessions.validate.mockResolvedValueOnce(null as never);
    const state = await svc.getState('bad');
    expect(state.authenticated).toBe(false);
    expect(state.operator).toBeNull();
  });

  it('creates exactly one operator on first-run passkey setup and issues a session', async () => {
    const { svc, state, audit } = deps();
    const secret = await svc.finishSetupPasskey('A@B.com ', {} as never, 'ch');
    expect(secret).toBe('sess-secret'); // session issued at passkey-finish (Option A)
    expect(state.operator).not.toBeNull();
    expect(state.operator!.email).toBe('a@b.com'); // normalized (trim + lowercase)
    expect(state.passkeys).toBe(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'operator.created' }));
  });

  it('refuses a second self-registration (single-operator invariant)', async () => {
    const { svc } = deps({ operator: { id: 'op_1', email: 'a@b.com' } });
    await expect(svc.beginSetupPasskey('intruder@x.com')).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.finishSetupPasskey('intruder@x.com', {} as never, 'ch')).rejects.toBeInstanceOf(ConflictException);
  });

  it('confirms TOTP enrollment (session already issued at passkey-finish)', async () => {
    const { svc, state } = deps({ operator: { id: 'op_1', email: 'a@b.com' }, passkeys: 1, totp: { confirmedAt: null } });
    await expect(svc.finishSetupTotp('123456')).resolves.toBeUndefined();
    expect(state.totp!.confirmedAt).not.toBeNull();
  });

  it('rejects TOTP login with a bad code and audits the failure', async () => {
    const { svc, totp, audit } = deps({ operator: { id: 'op_1', email: 'a@b.com' }, passkeys: 1, totp: { confirmedAt: new Date() } });
    totp.verifyForOperator.mockResolvedValueOnce(false);
    await expect(svc.loginTotp('000000')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.failed' }));
  });

  it('issues a session on a successful TOTP login', async () => {
    const { svc } = deps({ operator: { id: 'op_1', email: 'a@b.com' }, passkeys: 1, totp: { confirmedAt: new Date() } });
    expect(await svc.loginTotp('123456')).toBe('sess-secret');
  });
});
