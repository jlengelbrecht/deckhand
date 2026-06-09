import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@deckhand/db';
import { describe, expect, it } from 'vitest';
import type { AuditService } from '../../common/audit.service.js';
import type { PrismaService } from '../../db/prisma.service.js';
import { HostsService } from './hosts.service.js';

interface HostRow {
  id: string;
  operatorId: string;
  name: string;
  address: string;
  reachability: string;
  agentId: string | null;
  lastSeenAt: Date | null;
  remoteDesktopType: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface JoinRow {
  hostId: string;
}

/** In-memory stand-in for the Host + ProjectHost Prisma delegates. */
function fakePrisma(joins: JoinRow[] = []): { service: PrismaService; hosts: HostRow[] } {
  const hosts: HostRow[] = [];
  let clock = 0;
  const host = {
    findFirst: ({ where }: { where: { id?: string; operatorId?: string; name?: string } }) =>
      Promise.resolve(
        hosts.find(
          (h) =>
            (where.id === undefined || h.id === where.id) &&
            (where.operatorId === undefined || h.operatorId === where.operatorId) &&
            (where.name === undefined || h.name === where.name),
        ) ?? null,
      ),
    create: ({
      data,
    }: {
      data: Pick<HostRow, 'id' | 'operatorId' | 'name' | 'address'>;
    }) => {
      clock += 1;
      const now = new Date(clock * 1000);
      const row: HostRow = {
        reachability: 'unknown',
        agentId: null,
        lastSeenAt: null,
        remoteDesktopType: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      hosts.push(row);
      return Promise.resolve(row);
    },
    findMany: ({
      where,
      orderBy,
    }: {
      where: { operatorId: string };
      orderBy?: { createdAt: 'asc' | 'desc' };
    }) => {
      const list = hosts.filter((h) => h.operatorId === where.operatorId);
      if (orderBy?.createdAt === 'desc') {
        list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return Promise.resolve(list);
    },
    update: ({
      where,
      data,
    }: {
      where: { id: string };
      data: Partial<Pick<HostRow, 'reachability' | 'agentId' | 'lastSeenAt' | 'remoteDesktopType'>>;
    }) => {
      const row = hosts.find((h) => h.id === where.id);
      if (!row) return Promise.reject(new Error('record not found'));
      clock += 1;
      Object.assign(row, data, { updatedAt: new Date(clock * 1000) });
      return Promise.resolve(row);
    },
    delete: ({ where }: { where: { id: string } }) => {
      const i = hosts.findIndex((h) => h.id === where.id);
      const [removed] = hosts.splice(i, 1);
      return Promise.resolve(removed);
    },
  };
  const projectHost = {
    count: ({ where }: { where: { hostId: string } }) =>
      Promise.resolve(joins.filter((j) => j.hostId === where.hostId).length),
  };
  return { service: { client: { host, projectHost } } as unknown as PrismaService, hosts };
}

function fakeAudit(): { service: AuditService; events: { action: string; target?: string }[] } {
  const events: { action: string; target?: string }[] = [];
  const service = {
    record: (e: { action: string; target?: string }) => {
      events.push(e);
      return Promise.resolve();
    },
  } as unknown as AuditService;
  return { service, events };
}

const OP = 'op_01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('HostsService (Story 1.6)', () => {
  it('registers a host with defaults and audits the creation (no secret)', async () => {
    const { service: prisma, hosts } = fakePrisma();
    const { service: audit, events } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    const created = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });

    expect(created.id).toMatch(/^host_/);
    expect(created.reachability).toBe('unknown');
    expect(created.agentId).toBeNull();
    expect(created.lastSeenAt).toBeNull();
    expect(hosts).toHaveLength(1);
    expect(events).toEqual([{ actor: OP, action: 'host.created', target: created.id, metadata: { name: 'dev-vm-1' } }]);
    expect(JSON.stringify(events)).not.toMatch(/secret|token|password/i);
  });

  it('refuses a duplicate host name for the same operator (409)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });

    await expect(svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.6' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('lists the operator hosts newest-first', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const a = await svc.create(OP, { name: 'a', address: '1' });
    const b = await svc.create(OP, { name: 'b', address: '2' });

    const list = await svc.list(OP);
    expect(list.map((h) => h.id)).toEqual([b.id, a.id]);
  });

  it('refuses get on an unknown host (404)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    await expect(svc.get(OP, 'host_missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('removes an unbound host and audits the deletion', async () => {
    const { service: prisma, hosts } = fakePrisma();
    const { service: audit, events } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'a', address: '1' });

    await svc.remove(OP, h.id);
    expect(hosts).toHaveLength(0);
    expect(events.at(-1)).toEqual({ actor: OP, action: 'host.deleted', target: h.id });
  });

  it('refuses removing a host bound to a project (409, never silent)', async () => {
    const h = { id: 'host_bound', operatorId: OP, name: 'a', address: '1' };
    const { service: prisma, hosts } = fakePrisma([{ hostId: 'host_bound' }]);
    hosts.push({
      ...h,
      reachability: 'unknown',
      agentId: null,
      lastSeenAt: null,
      remoteDesktopType: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    await expect(svc.remove(OP, 'host_bound')).rejects.toBeInstanceOf(ConflictException);
    expect(hosts).toHaveLength(1); // not deleted
  });

  it('refuses removing an unknown host (404)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    await expect(svc.remove(OP, 'host_missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('markReachable records the agent id + lastSeenAt and flips reachability (Story 2.1)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });
    expect(h.reachability).toBe('unknown');

    const agentId = 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0';
    const updated = await svc.markReachable(h.id, agentId);

    expect(updated.reachability).toBe('reachable');
    expect(updated.agentId).toBe(agentId);
    expect(updated.lastSeenAt).not.toBeNull();
    expect(updated.remoteDesktopType).toBeNull();
  });

  it('markReachable persists the advertised remote-desktop capability (Story 2.6)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });

    const updated = await svc.markReachable(h.id, 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0', 'vnc');

    expect(updated.remoteDesktopType).toBe('vnc');
    const fetched = await svc.get(OP, h.id);
    expect(fetched.remoteDesktopType).toBe('vnc');
  });

  it('recordHealthTick refreshes the remote-desktop capability as the agent re-declares it (Story 2.6)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });
    await svc.markReachable(h.id, 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0', 'vnc');

    // The host's VNC server is later turned off; the next tick clears capability.
    await svc.recordHealthTick(h.id, null);
    expect((await svc.get(OP, h.id)).remoteDesktopType).toBeNull();

    // …and a later tick re-advertises it.
    await svc.recordHealthTick(h.id, 'vnc');
    expect((await svc.get(OP, h.id)).remoteDesktopType).toBe('vnc');
  });

  it('markUnreachable clears the agent id but preserves lastSeenAt (Story 2.1)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });
    const agentId = 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0';
    const reachable = await svc.markReachable(h.id, agentId);

    const down = await svc.markUnreachable(h.id, agentId);

    expect(down).not.toBeNull();
    expect(down?.reachability).toBe('unreachable');
    expect(down?.agentId).toBeNull();
    expect(down?.lastSeenAt).toBe(reachable.lastSeenAt); // last-contact preserved
  });

  it('markUnreachable is a no-op (null) when a newer agent owns the host (CAS, Story 2.1)', async () => {
    // Reconnect churn: an old connection's teardown must not down a host that a
    // newer connection just re-registered under a different agent id.
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });
    await svc.markReachable(h.id, 'agt_NEWconnection00000000000');

    const stale = await svc.markUnreachable(h.id, 'agt_OLDconnection00000000000');

    expect(stale).toBeNull(); // stale teardown ignored
    const current = await svc.get(OP, h.id);
    expect(current.reachability).toBe('reachable'); // newer connection preserved
    expect(current.agentId).toBe('agt_NEWconnection00000000000');
  });

  it('markReachable maps a host deleted mid-session to 404, not 500 (P2025 backstop)', async () => {
    const prisma = {
      client: {
        host: {
          update: () =>
            Promise.reject(
              new Prisma.PrismaClientKnownRequestError('Record to update not found', {
                code: 'P2025',
                clientVersion: 'test',
              }),
            ),
        },
      },
    } as unknown as PrismaService;
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    await expect(svc.markReachable('host_gone', 'agt_x')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('recordHealthTick swallows a host deleted mid-session (P2025 is a no-op, not a throw)', async () => {
    const prisma = {
      client: {
        host: {
          update: () =>
            Promise.reject(
              new Prisma.PrismaClientKnownRequestError('Record to update not found', {
                code: 'P2025',
                clientVersion: 'test',
              }),
            ),
        },
      },
    } as unknown as PrismaService;
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    await expect(svc.recordHealthTick('host_gone')).resolves.toBeUndefined();
  });

  it('recordHealthTick bumps lastSeenAt without changing reachability (Story 2.1)', async () => {
    const { service: prisma } = fakePrisma();
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);
    const h = await svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' });
    const agentId = 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0';
    await svc.markReachable(h.id, agentId);

    await svc.recordHealthTick(h.id);
    const after = await svc.get(OP, h.id);

    // A tick refreshes lastSeenAt but leaves reachability + agentId untouched.
    expect(after.reachability).toBe('reachable');
    expect(after.agentId).toBe(agentId);
    expect(after.lastSeenAt).not.toBeNull();
  });

  it('maps a concurrent duplicate-name constraint violation to 409, not 500 (P2002 backstop)', async () => {
    // The pre-check passes (findFirst → null) but a racing create already took
    // the name; the @@unique constraint fires as P2002.
    const prisma = {
      client: {
        host: {
          findFirst: () => Promise.resolve(null),
          create: () =>
            Promise.reject(
              new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
                code: 'P2002',
                clientVersion: 'test',
              }),
            ),
        },
      },
    } as unknown as PrismaService;
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    await expect(svc.create(OP, { name: 'dev-vm-1', address: '10.0.0.5' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps a concurrent bind FK violation on delete to 409, not 500 (P2003 backstop)', async () => {
    // The bound-count pre-check returns 0 but a project binds the host before the
    // delete; the FK onDelete:Restrict fires as P2003.
    const prisma = {
      client: {
        host: {
          findFirst: () => Promise.resolve({ id: 'host_x', operatorId: OP, name: 'a', address: '1' }),
          delete: () =>
            Promise.reject(
              new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
                code: 'P2003',
                clientVersion: 'test',
              }),
            ),
        },
        projectHost: { count: () => Promise.resolve(0) },
      },
    } as unknown as PrismaService;
    const { service: audit } = fakeAudit();
    const svc = new HostsService(prisma, audit);

    await expect(svc.remove(OP, 'host_x')).rejects.toBeInstanceOf(ConflictException);
  });
});
