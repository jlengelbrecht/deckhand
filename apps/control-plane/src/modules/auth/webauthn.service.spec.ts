import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../config/env.js';
import type { PrismaService } from '../../db/prisma.service.js';

// The real authenticator crypto is exercised by the Playwright virtual
// authenticator (Task 8). Here we mock @simplewebauthn/server to test the
// service's orchestration: challenge persistence/consumption, credential
// mapping, counter advance, and the null/error paths.
vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(() => Promise.resolve({ challenge: 'reg-chal' })),
  verifyRegistrationResponse: vi.fn(() =>
    Promise.resolve({
      verified: true,
      registrationInfo: {
        credential: { id: 'cred-1', publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] },
      },
    }),
  ),
  generateAuthenticationOptions: vi.fn(() => Promise.resolve({ challenge: 'auth-chal' })),
  verifyAuthenticationResponse: vi.fn(() =>
    Promise.resolve({ verified: true, authenticationInfo: { newCounter: 7 } }),
  ),
}));

import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { WebAuthnService } from './webauthn.service.js';

const env = { rpId: 'localhost', rpName: 'Deckhand', rpOrigins: ['http://localhost:5173'] } as Env;

interface Challenge { id: string; kind: string; challenge: string; operatorId: string | null; expiresAt: Date }
interface Cred { id: string; operatorId: string; credentialId: string; publicKey: string; counter: bigint; transports: string[] }

function fakePrisma(seed: { challenges?: Challenge[]; creds?: Cred[] } = {}) {
  const challenges = seed.challenges ?? [];
  const creds = seed.creds ?? [];
  const client = {
    authChallenge: {
      create: ({ data }: { data: Challenge }) => {
        challenges.push(data);
        return Promise.resolve(data);
      },
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(challenges.find((c) => c.id === where.id) ?? null),
      deleteMany: ({ where }: { where: { id?: string; expiresAt?: { lt: Date } } }) => {
        let count = 0;
        if (where.id !== undefined) {
          const i = challenges.findIndex((c) => c.id === where.id);
          if (i >= 0) { challenges.splice(i, 1); count = 1; }
        } else if (where.expiresAt) {
          const cutoff = where.expiresAt.lt.getTime();
          for (let i = challenges.length - 1; i >= 0; i--) {
            if (challenges[i]!.expiresAt.getTime() < cutoff) { challenges.splice(i, 1); count += 1; }
          }
        }
        return Promise.resolve({ count });
      },
    },
    webAuthnCredential: {
      findMany: ({ where }: { where: { operatorId: string } }) =>
        Promise.resolve(creds.filter((c) => c.operatorId === where.operatorId)),
      findUnique: ({ where }: { where: { credentialId: string } }) =>
        Promise.resolve(creds.find((c) => c.credentialId === where.credentialId) ?? null),
      update: ({ where, data }: { where: { id: string }; data: Partial<Cred> }) => {
        const c = creds.find((x) => x.id === where.id);
        if (c) Object.assign(c, data);
        return Promise.resolve(c);
      },
    },
  };
  return { service: { client } as unknown as PrismaService, challenges, creds };
}

describe('WebAuthnService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('beginRegistration persists a challenge and returns options', async () => {
    const fake = fakePrisma();
    const svc = new WebAuthnService(fake.service, env);
    const { options, challengeId } = await svc.beginRegistration('op@example.com', null);
    expect(options.challenge).toBe('reg-chal');
    expect(fake.challenges).toHaveLength(1);
    expect(fake.challenges[0]!.id).toBe(challengeId);
    expect(fake.challenges[0]!.kind).toBe('registration');
  });

  it('finishRegistration consumes the challenge and maps the credential', async () => {
    const fake = fakePrisma({
      challenges: [{ id: 'ch1', kind: 'registration', challenge: 'reg-chal', operatorId: null, expiresAt: new Date(Date.now() + 60_000) }],
    });
    const svc = new WebAuthnService(fake.service, env);
    const result = await svc.finishRegistration('ch1', {} as never);
    expect(result).toEqual({
      credentialId: 'cred-1',
      publicKey: Buffer.from([1, 2, 3]).toString('base64url'),
      counter: 0,
      transports: ['internal'],
    });
    expect(fake.challenges).toHaveLength(0); // consumed
  });

  it('finishRegistration returns null on a missing challenge', async () => {
    const svc = new WebAuthnService(fakePrisma().service, env);
    expect(await svc.finishRegistration('nope', {} as never)).toBeNull();
    expect(verifyRegistrationResponse).not.toHaveBeenCalled();
  });

  it('finishRegistration returns null on an expired challenge', async () => {
    const fake = fakePrisma({
      challenges: [{ id: 'ch1', kind: 'registration', challenge: 'reg-chal', operatorId: null, expiresAt: new Date(Date.now() - 1000) }],
    });
    const svc = new WebAuthnService(fake.service, env);
    expect(await svc.finishRegistration('ch1', {} as never)).toBeNull();
    expect(fake.challenges).toHaveLength(0); // still cleaned up
  });

  it('beginAuthentication returns null when the operator has no credentials', async () => {
    const svc = new WebAuthnService(fakePrisma().service, env);
    expect(await svc.beginAuthentication('op_1')).toBeNull();
  });

  it('finishAuthentication verifies, advances the counter, and returns the operator', async () => {
    const fake = fakePrisma({
      challenges: [{ id: 'ch1', kind: 'authentication', challenge: 'auth-chal', operatorId: 'op_1', expiresAt: new Date(Date.now() + 60_000) }],
      creds: [{ id: 'c1', operatorId: 'op_1', credentialId: 'cred-1', publicKey: 'AQID', counter: 3n, transports: ['internal'] }],
    });
    const svc = new WebAuthnService(fake.service, env);
    const result = await svc.finishAuthentication('ch1', { id: 'cred-1' } as never);
    expect(result).toEqual({ operatorId: 'op_1' });
    expect(fake.creds[0]!.counter).toBe(7n); // advanced from newCounter (BigInt)
    expect(verifyAuthenticationResponse).toHaveBeenCalledOnce();
  });

  it('finishAuthentication returns null for an unknown credential', async () => {
    const fake = fakePrisma({
      challenges: [{ id: 'ch1', kind: 'authentication', challenge: 'auth-chal', operatorId: 'op_1', expiresAt: new Date(Date.now() + 60_000) }],
    });
    const svc = new WebAuthnService(fake.service, env);
    expect(await svc.finishAuthentication('ch1', { id: 'ghost' } as never)).toBeNull();
  });
});
