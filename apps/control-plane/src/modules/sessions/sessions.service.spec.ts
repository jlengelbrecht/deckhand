import 'reflect-metadata';
import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { Prisma } from '@deckhand/db';
import { id, type HostSummary } from '@deckhand/contracts';
import type { Env } from '../../config/env.js';
import type { PrismaService } from '../../db/prisma.service.js';
import type { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';
import {
  AgentCommandError,
  type AgentConnectionRegistry,
  NoLiveAgentError,
} from '../agents/agent-connection.registry.js';
import type { RegistryService } from '../projects/registry.service.js';
import type { SafetyService } from '../safety/safety.service.js';
import { SessionsService } from './sessions.service.js';

interface SessionRow {
  id: string;
  operatorId: string;
  hostId: string;
  projectId: string;
  mode: string;
  status: string;
  agentPid: number | null;
  startedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** In-memory stand-in for the session delegate + a serializable $transaction. */
function fakePrisma(seed: Partial<SessionRow>[] = []): {
  service: PrismaService;
  sessions: SessionRow[];
} {
  let clock = 0;
  const now = (): Date => new Date(++clock * 1000);
  const sessions: SessionRow[] = seed.map((s) => ({
    id: s.id ?? id.session.generate(),
    operatorId: s.operatorId ?? 'op_1',
    hostId: s.hostId ?? id.host.generate(),
    projectId: s.projectId ?? id.project.generate(),
    mode: s.mode ?? 'normal',
    status: s.status ?? 'running',
    agentPid: s.agentPid ?? null,
    startedAt: s.startedAt ?? null,
    createdAt: now(),
    updatedAt: now(),
  }));

  const session = {
    count: ({ where }: { where: { projectId: string; status: { in: string[] } } }) =>
      Promise.resolve(
        sessions.filter(
          (r) => r.projectId === where.projectId && where.status.in.includes(r.status),
        ).length,
      ),
    create: ({ data }: { data: Omit<SessionRow, 'createdAt' | 'updatedAt' | 'agentPid' | 'startedAt'> }) => {
      const ts = now();
      const row: SessionRow = { agentPid: null, startedAt: null, createdAt: ts, updatedAt: ts, ...data };
      sessions.push(row);
      return Promise.resolve(row);
    },
    update: ({ where, data }: { where: { id: string }; data: Partial<SessionRow> }) => {
      const row = sessions.find((r) => r.id === where.id);
      if (!row) return Promise.reject(new Error('no such session'));
      Object.assign(row, data, { updatedAt: now() });
      return Promise.resolve(row);
    },
  };

  interface FakeClient {
    session: typeof session;
    $transaction: <T>(fn: (tx: FakeClient) => Promise<T>) => Promise<T>;
  }
  // Serializable isolation is a DB concern; the fake just runs the callback against
  // the same client (the count→create atomicity is asserted via the resulting state).
  const client: FakeClient = {
    session,
    $transaction: (fn) => fn(client),
  };
  return { service: { client } as unknown as PrismaService, sessions };
}

const hostSummary = (reachability: HostSummary['reachability']): HostSummary => ({
  id: id.host.generate(),
  name: 'dev-vm',
  address: '10.0.0.5',
  reachability,
  agentId: reachability === 'reachable' ? 'agt_1' : null,
  lastSeenAt: null,
  createdAt: '2026-06-07T12:00:00.000Z',
  updatedAt: '2026-06-07T12:00:00.000Z',
});

function fakeRegistry(host: HostSummary | null): RegistryService {
  return {
    resolve: (_op: string, hostId: string, projectId: string) => {
      if (!host) return Promise.reject(new NotFoundException(problem(404, 'Not Found', 'No such host.')));
      return Promise.resolve({ host: { ...host, id: hostId }, project: { id: projectId } });
    },
  } as unknown as RegistryService;
}

function fakeConnections(opts: {
  live: boolean;
  spawn?: () => Promise<{ pid: number; startedAt: string }>;
}): { service: AgentConnectionRegistry; calls: unknown[] } {
  const calls: unknown[] = [];
  const service = {
    get: () => (opts.live ? { agentId: 'agt_1', operatorId: 'op_1', client: {} } : undefined),
    spawnSession: (hostId: string, args: unknown) => {
      calls.push({ hostId, args });
      if (!opts.live) return Promise.reject(new NoLiveAgentError(hostId));
      return (opts.spawn ?? (() => Promise.resolve({ pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' })))();
    },
  } as unknown as AgentConnectionRegistry;
  return { service, calls };
}

function fakeSafety(envelope: { id: string } | null): SafetyService {
  return { getActiveEnvelope: () => Promise.resolve(envelope) } as unknown as SafetyService;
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

const env = (cap: number): Env => ({ sessionsMaxPerProject: cap }) as unknown as Env;

const OP = 'op_01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('SessionsService.spawn (Story 2.2)', () => {
  const hostId = id.host.generate();
  const projectId = id.project.generate();

  // ---- AC1 ----------------------------------------------------------------
  it('AC1: normal spawn → process started, ses_ row persisted running with host/project/mode + pid', async () => {
    const prisma = fakePrisma();
    const conns = fakeConnections({ live: true });
    const audit = fakeAudit();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      conns.service,
      fakeSafety(null),
      audit.service,
      env(5),
    );

    const summary = await svc.spawn(OP, { hostId, projectId, mode: 'normal' });

    expect(summary.id.startsWith('ses_')).toBe(true);
    expect(summary).toMatchObject({ hostId, projectId, mode: 'normal', status: 'running', agentPid: 4242 });
    // The Agent was commanded with the CP-minted id (AC5: typed tool only).
    expect(conns.calls).toEqual([{ hostId, args: { sessionId: summary.id, projectId, mode: 'normal' } }]);
    expect(audit.events.map((e) => e.action)).toContain('session.spawned');
    expect(prisma.sessions).toHaveLength(1);
    expect(prisma.sessions[0]?.status).toBe('running');
  });

  // ---- AC2 ----------------------------------------------------------------
  it('AC2: unattended with NO active envelope → refused naming the envelope; no agent call, no running row', async () => {
    const prisma = fakePrisma();
    const conns = fakeConnections({ live: true });
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      conns.service,
      fakeSafety(null), // no envelope (v1)
      fakeAudit().service,
      env(5),
    );

    await expect(svc.spawn(OP, { hostId, projectId, mode: 'unattended' })).rejects.toThrow(
      ConflictException,
    );
    await expect(
      svc.spawn(OP, { hostId, projectId, mode: 'unattended' }).catch((e: ConflictException) => {
        throw new Error((e.getResponse() as { detail: string }).detail);
      }),
    ).rejects.toThrow(/Safety Envelope/i);
    expect(conns.calls).toHaveLength(0);
    expect(prisma.sessions).toHaveLength(0);
  });

  it('AC2: a NORMAL session is unaffected by the (absent) envelope gate', async () => {
    const prisma = fakePrisma();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      fakeConnections({ live: true }).service,
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );
    const summary = await svc.spawn(OP, { hostId, projectId, mode: 'normal' });
    expect(summary.status).toBe('running');
  });

  it('AC2: unattended WITH an active envelope is allowed (Epic 5 forward-path)', async () => {
    const prisma = fakePrisma();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      fakeConnections({ live: true }).service,
      fakeSafety({ id: 'env_1' }),
      fakeAudit().service,
      env(5),
    );
    const summary = await svc.spawn(OP, { hostId, projectId, mode: 'unattended' });
    expect(summary).toMatchObject({ mode: 'unattended', status: 'running' });
  });

  // ---- AC3 ----------------------------------------------------------------
  it('AC3: no live agent connection → refused immediately with host_… unreachable; nothing persisted', async () => {
    const prisma = fakePrisma();
    const conns = fakeConnections({ live: false });
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')), // column says reachable, but no live conn
      conns.service,
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );

    await expect(
      svc.spawn(OP, { hostId, projectId, mode: 'normal' }).catch((e: ConflictException) => {
        throw new Error((e.getResponse() as { detail: string }).detail);
      }),
    ).rejects.toThrow(/unreachable/);
    expect(conns.calls).toHaveLength(0);
    expect(prisma.sessions).toHaveLength(0);
  });

  it('AC3: a host whose reachability column is not reachable → refused', async () => {
    const svc = new SessionsService(
      fakePrisma().service,
      fakeRegistry(hostSummary('unreachable')),
      fakeConnections({ live: true }).service, // even a live conn can't override the column gate
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );
    await expect(svc.spawn(OP, { hostId, projectId, mode: 'normal' })).rejects.toThrow(ConflictException);
  });

  it('refuses an unknown/unbound host+project (resolve 404)', async () => {
    const svc = new SessionsService(
      fakePrisma().service,
      fakeRegistry(null),
      fakeConnections({ live: true }).service,
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );
    await expect(svc.spawn(OP, { hostId, projectId, mode: 'normal' })).rejects.toThrow(NotFoundException);
  });

  // ---- AC4 ----------------------------------------------------------------
  it('AC4: at the per-project cap → refused naming the cap', async () => {
    // Two running sessions already; cap = 2.
    const prisma = fakePrisma([
      { projectId, status: 'running' },
      { projectId, status: 'spawning' },
    ]);
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      fakeConnections({ live: true }).service,
      fakeSafety(null),
      fakeAudit().service,
      env(2),
    );
    await expect(
      svc.spawn(OP, { hostId, projectId, mode: 'normal' }).catch((e: ConflictException) => {
        throw new Error((e.getResponse() as { detail: string }).detail);
      }),
    ).rejects.toThrow(/cap of 2/);
  });

  it('AC4: under the cap → succeeds, and concurrent sessions get distinct addressable ids', async () => {
    const prisma = fakePrisma();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      fakeConnections({ live: true }).service,
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );
    const a = await svc.spawn(OP, { hostId, projectId, mode: 'normal' });
    const b = await svc.spawn(OP, { hostId, projectId, mode: 'normal' });
    expect(a.id).not.toBe(b.id);
    expect(prisma.sessions.map((s) => s.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('AC4: a serializable write-conflict (P2034) at commit → clean retryable 409, not a raw 500', async () => {
    // The serializable count→insert that loses the race aborts with P2034; the
    // cap invariant holds, so it must surface as a clean 409 — never an unmapped 500.
    const conflict = new Prisma.PrismaClientKnownRequestError('write conflict', {
      code: 'P2034',
      clientVersion: 'test',
    });
    const prismaService = {
      client: { $transaction: () => Promise.reject(conflict) },
    } as unknown as PrismaService;
    const conns = fakeConnections({ live: true });
    const svc = new SessionsService(
      prismaService,
      fakeRegistry(hostSummary('reachable')),
      conns.service,
      fakeSafety(null),
      fakeAudit().service,
      env(5),
    );

    await expect(
      svc.spawn(OP, { hostId, projectId, mode: 'normal' }).catch((e: ConflictException) => {
        // Must be a ConflictException (409), not the raw P2034 leaking as a 500.
        expect(e).toBeInstanceOf(ConflictException);
        throw new Error((e.getResponse() as { detail: string }).detail);
      }),
    ).rejects.toThrow(/conflict/i);
    expect(conns.calls).toHaveLength(0); // refused before the agent is contacted
  });

  // ---- AC1 failure path ---------------------------------------------------
  it('marks the row failed + audits + 502 when the Agent cannot start the session', async () => {
    const prisma = fakePrisma();
    const audit = fakeAudit();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      fakeConnections({
        live: true,
        spawn: () => Promise.reject(new AgentCommandError('ENOENT')),
      }).service,
      fakeSafety(null),
      audit.service,
      env(5),
    );

    await expect(svc.spawn(OP, { hostId, projectId, mode: 'normal' })).rejects.toThrow(
      BadGatewayException,
    );
    expect(prisma.sessions[0]?.status).toBe('failed');
    expect(audit.events.map((e) => e.action)).toContain('session.spawn_failed');
  });
});
