import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from './audit.service.js';

interface Entry { id: string; actor: string; action: string; target: string | null; metadata?: object }

function fakePrisma(): { service: PrismaService; entries: Entry[] } {
  const entries: Entry[] = [];
  const delegate = {
    create: ({ data }: { data: Entry }) => {
      entries.push(data);
      return Promise.resolve(data);
    },
  };
  return { service: { client: { auditLogEntry: delegate } } as unknown as PrismaService, entries };
}

describe('AuditService', () => {
  it('records an auth event with actor + action and no secret material', async () => {
    const { service, entries } = fakePrisma();
    await new AuditService(service).record({
      actor: 'op_1',
      action: 'auth.login.succeeded',
      target: 'op_1',
      metadata: { factor: 'passkey' },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.action).toBe('auth.login.succeeded');
    expect(entries[0]!.actor).toBe('op_1');
    expect(JSON.stringify(entries[0])).not.toMatch(/secret|token|password|code/i);
  });

  it('never throws when the audit write fails (auth path must not break)', async () => {
    const failing = {
      client: { auditLogEntry: { create: () => Promise.reject(new Error('db down')) } },
    } as unknown as PrismaService;
    await expect(new AuditService(failing).record({ actor: 'anonymous', action: 'auth.login.failed' })).resolves.toBeUndefined();
  });
});
