import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { Env } from '../../config/env.js';
import type { PrismaService } from '../../db/prisma.service.js';
import { hashToken } from './auth-crypto.js';
import { SessionService } from './session.service.js';

interface Row {
  id: string;
  operatorId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

/** Minimal in-memory stand-in for the OperatorSession Prisma delegate. */
function fakePrisma(): { service: PrismaService; rows: Row[] } {
  const rows: Row[] = [];
  const delegate = {
    create: ({ data }: { data: Omit<Row, 'revokedAt' | 'lastUsedAt'> }) => {
      const row: Row = { revokedAt: null, lastUsedAt: null, ...data };
      rows.push(row);
      return Promise.resolve(row);
    },
    findUnique: ({ where }: { where: { tokenHash: string } }) =>
      Promise.resolve(rows.find((r) => r.tokenHash === where.tokenHash) ?? null),
    update: ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      const row = rows.find((r) => r.id === where.id);
      if (row) Object.assign(row, data);
      return Promise.resolve(row);
    },
    updateMany: ({ where, data }: { where: { tokenHash: string; revokedAt: null }; data: Partial<Row> }) => {
      let count = 0;
      for (const r of rows) {
        if (r.tokenHash === where.tokenHash && r.revokedAt === null) {
          Object.assign(r, data);
          count += 1;
        }
      }
      return Promise.resolve({ count });
    },
    deleteMany: () => {
      // Mirror the opportunistic cleanup: drop expired or revoked rows.
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i]!;
        if (r.expiresAt.getTime() < Date.now() || r.revokedAt !== null) rows.splice(i, 1);
      }
      return Promise.resolve({ count: before - rows.length });
    },
  };
  return { service: { client: { operatorSession: delegate } } as unknown as PrismaService, rows };
}

const env = { sessionTtlHours: 12 } as Env;

describe('SessionService', () => {
  it('creates a session and validates the returned secret', async () => {
    const { service, rows } = fakePrisma();
    const svc = new SessionService(service, env);
    const secret = await svc.create('op_1');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(hashToken(secret));
    expect(rows[0]!.tokenHash).not.toBe(secret); // raw value never stored
    expect(await svc.validate(secret)).toEqual({ operatorId: 'op_1' });
  });

  it('denies an unknown / empty secret', async () => {
    const { service } = fakePrisma();
    const svc = new SessionService(service, env);
    expect(await svc.validate('nope')).toBeNull();
    expect(await svc.validate('')).toBeNull();
  });

  it('denies an expired session (no grace)', async () => {
    const { service, rows } = fakePrisma();
    const svc = new SessionService(service, env);
    const secret = await svc.create('op_1');
    rows[0]!.expiresAt = new Date(Date.now() - 1000);
    expect(await svc.validate(secret)).toBeNull();
  });

  it('denies a revoked session immediately', async () => {
    const { service } = fakePrisma();
    const svc = new SessionService(service, env);
    const secret = await svc.create('op_1');
    await svc.revoke(secret);
    expect(await svc.validate(secret)).toBeNull();
  });
});
