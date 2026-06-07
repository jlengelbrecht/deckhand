import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../db/prisma.service.js';
import { ApiTokenService } from './api-token.service.js';
import type { AuditService } from '../../common/audit.service.js';
import { hashToken } from './auth-crypto.js';

interface Row {
  id: string;
  operatorId: string;
  name: string;
  tokenHash: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** Minimal in-memory stand-in for the ApiToken Prisma delegate. */
function fakePrisma(): { service: PrismaService; rows: Row[] } {
  const rows: Row[] = [];
  const delegate = {
    create: ({ data }: { data: Pick<Row, 'id' | 'operatorId' | 'name' | 'tokenHash' | 'scopes'> }) => {
      const row: Row = {
        createdAt: new Date(),
        lastUsedAt: null,
        revokedAt: null,
        ...data,
      };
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
    updateMany: ({
      where,
      data,
    }: {
      where: { id: string; operatorId?: string; revokedAt: null };
      data: Partial<Row>;
    }) => {
      let count = 0;
      for (const r of rows) {
        const ownerMatch = where.operatorId === undefined || r.operatorId === where.operatorId;
        if (r.id === where.id && ownerMatch && r.revokedAt === null) {
          Object.assign(r, data);
          count += 1;
        }
      }
      return Promise.resolve({ count });
    },
    findMany: ({ where }: { where: { operatorId: string } }) =>
      Promise.resolve(
        rows
          .filter((r) => r.operatorId === where.operatorId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      ),
  };
  return { service: { client: { apiToken: delegate } } as unknown as PrismaService, rows };
}

const audit = (): AuditService => ({ record: vi.fn(() => Promise.resolve()) }) as unknown as AuditService;

describe('ApiTokenService', () => {
  it('issues a token: opaque dk_ secret, only the hash stored, secret returned once', async () => {
    const { service, rows } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const issued = await svc.issue('op_1', 'agent-vm-1', ['identity:read']);
    expect(issued.token.startsWith('dk_')).toBe(true);
    expect(issued.scopes).toEqual(['identity:read']);
    expect(issued.id.startsWith('tok_')).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(hashToken(issued.token));
    expect(rows[0]!.tokenHash).not.toBe(issued.token); // raw secret never stored
  });

  it('validates a live token to its principal + bumps lastUsedAt (use recorded)', async () => {
    const { service, rows } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const issued = await svc.issue('op_1', 'agent', ['identity:read']);
    const principal = await svc.validate(issued.token);
    expect(principal).toEqual({
      operatorId: 'op_1',
      scopes: ['identity:read'],
      tokenId: issued.id,
    });
    expect(rows[0]!.lastUsedAt).not.toBeNull();
  });

  it('denies an unknown / empty secret', async () => {
    const { service } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    expect(await svc.validate('dk_nope')).toBeNull();
    expect(await svc.validate('')).toBeNull();
  });

  it('denies a revoked token on its very next request (AC3, immediate)', async () => {
    const { service } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const issued = await svc.issue('op_1', 'agent', ['identity:read']);
    expect(await svc.revoke(issued.id, 'op_1')).toBe(true);
    expect(await svc.validate(issued.token)).toBeNull();
  });

  it('revokes one token without affecting the others (AC3, independent)', async () => {
    const { service } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const a = await svc.issue('op_1', 'a', ['identity:read']);
    const b = await svc.issue('op_1', 'b', ['identity:read']);
    await svc.revoke(a.id, 'op_1');
    expect(await svc.validate(a.token)).toBeNull();
    expect(await svc.validate(b.token)).not.toBeNull();
  });

  it('revoke is idempotent and scoped to the owning operator', async () => {
    const { service } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const issued = await svc.issue('op_1', 'agent', ['identity:read']);
    expect(await svc.revoke(issued.id, 'op_other')).toBe(false); // not the owner
    expect(await svc.revoke(issued.id, 'op_1')).toBe(true);
    expect(await svc.revoke(issued.id, 'op_1')).toBe(false); // already revoked
  });

  it('lists token metadata without ever exposing the secret/hash', async () => {
    const { service } = fakePrisma();
    const svc = new ApiTokenService(service, audit());
    const issued = await svc.issue('op_1', 'agent', ['identity:read', 'tokens:read']);
    const list = await svc.list('op_1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: issued.id, name: 'agent', revokedAt: null });
    expect(JSON.stringify(list)).not.toContain(issued.token);
    expect('tokenHash' in list[0]!).toBe(false);
  });

  it('records issue + revoke to the audit log (never the secret)', async () => {
    const { service } = fakePrisma();
    const auditSvc = audit();
    const svc = new ApiTokenService(service, auditSvc);
    const issued = await svc.issue('op_1', 'agent', ['identity:read']);
    await svc.revoke(issued.id, 'op_1');
    const calls = (auditSvc.record as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.action)).toEqual(['token.issued', 'token.revoked']);
    expect(JSON.stringify(calls)).not.toContain(issued.token);
  });
});
