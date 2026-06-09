import 'reflect-metadata';
import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { Prisma } from '@deckhand/db';
import { id, type HostSummary, type SessionStatusChanged } from '@deckhand/contracts';
import type { Env } from '../../config/env.js';
import type { PrismaService } from '../../db/prisma.service.js';
import type { AuditService } from '../../common/audit.service.js';
import type { RealtimeGateway } from '../realtime/realtime.gateway.js';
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
  endedAt: Date | null;
  blockedReason: string | null;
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
    endedAt: s.endedAt ?? null,
    blockedReason: s.blockedReason ?? null,
    createdAt: now(),
    updatedAt: now(),
  }));

  type Where = {
    id?: string;
    operatorId?: string;
    projectId?: string;
    hostId?: string;
    status?: string | { in?: string[]; notIn?: string[] };
  };
  const matches = (r: SessionRow, where: Where): boolean => {
    if (where.id !== undefined && r.id !== where.id) return false;
    if (where.operatorId !== undefined && r.operatorId !== where.operatorId) return false;
    if (where.projectId !== undefined && r.projectId !== where.projectId) return false;
    if (where.hostId !== undefined && r.hostId !== where.hostId) return false;
    if (typeof where.status === 'string' && r.status !== where.status) return false;
    if (typeof where.status === 'object' && where.status.in !== undefined && !where.status.in.includes(r.status))
      return false;
    if (typeof where.status === 'object' && where.status.notIn !== undefined && where.status.notIn.includes(r.status))
      return false;
    return true;
  };

  const session = {
    count: ({ where }: { where: Where }) =>
      Promise.resolve(sessions.filter((r) => matches(r, where)).length),
    findMany: ({ where, orderBy }: { where: Where; orderBy?: { createdAt: 'desc' | 'asc' } }) => {
      let rows = sessions.filter((r) => matches(r, where));
      if (orderBy?.createdAt === 'desc') {
        rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return Promise.resolve(rows);
    },
    findFirst: ({ where }: { where: Where }) =>
      Promise.resolve(sessions.find((r) => matches(r, where)) ?? null),
    create: ({ data }: { data: Omit<SessionRow, 'createdAt' | 'updatedAt' | 'agentPid' | 'startedAt' | 'endedAt'> }) => {
      const ts = now();
      const row: SessionRow = {
        agentPid: null,
        startedAt: null,
        endedAt: null,
        createdAt: ts,
        updatedAt: ts,
        ...data,
      };
      sessions.push(row);
      return Promise.resolve(row);
    },
    update: ({ where, data }: { where: { id: string }; data: Partial<SessionRow> }) => {
      const row = sessions.find((r) => r.id === where.id);
      if (!row) return Promise.reject(new Error('no such session'));
      Object.assign(row, data, { updatedAt: now() });
      return Promise.resolve(row);
    },
    updateMany: ({ where, data }: { where: Where; data: Partial<SessionRow> }) => {
      const rows = sessions.filter((r) => matches(r, where));
      for (const row of rows) Object.assign(row, data, { updatedAt: now() });
      return Promise.resolve({ count: rows.length });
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
  remoteDesktopType: null,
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
  terminate?: () => Promise<{ exitedAt: string; exitCode: number | null }>;
}): { service: AgentConnectionRegistry; calls: unknown[]; terminateCalls: unknown[] } {
  const calls: unknown[] = [];
  const terminateCalls: unknown[] = [];
  const service = {
    get: () => (opts.live ? { agentId: 'agt_1', operatorId: 'op_1', client: {} } : undefined),
    spawnSession: (hostId: string, args: unknown) => {
      calls.push({ hostId, args });
      if (!opts.live) return Promise.reject(new NoLiveAgentError(hostId));
      return (opts.spawn ?? (() => Promise.resolve({ pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' })))();
    },
    terminateSession: (hostId: string, sessionId: string) => {
      terminateCalls.push({ hostId, sessionId });
      if (!opts.live) return Promise.reject(new NoLiveAgentError(hostId));
      return (
        opts.terminate ?? (() => Promise.resolve({ exitedAt: '2026-06-08T12:00:00.000Z', exitCode: null }))
      )();
    },
  } as unknown as AgentConnectionRegistry;
  return { service, calls, terminateCalls };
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

function fakeRealtime(): {
  service: RealtimeGateway;
  events: { type: string; data: SessionStatusChanged }[];
} {
  const events: { type: string; data: SessionStatusChanged }[] = [];
  const service = {
    broadcast: (type: string, data: SessionStatusChanged) => events.push({ type, data }),
  } as unknown as RealtimeGateway;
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
    const realtime = fakeRealtime();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      conns.service,
      fakeSafety(null),
      audit.service,
      env(5),
      realtime.service,
    );

    const summary = await svc.spawn(OP, { hostId, projectId, mode: 'normal' });

    expect(summary.id.startsWith('ses_')).toBe(true);
    expect(summary).toMatchObject({ hostId, projectId, mode: 'normal', status: 'running', agentPid: 4242 });
    expect(summary.endedAt).toBeNull();
    expect(summary.blockedReason).toBeNull();
    // The Agent was commanded with the CP-minted id (AC5: typed tool only).
    expect(conns.calls).toEqual([{ hostId, args: { sessionId: summary.id, projectId, mode: 'normal' } }]);
    expect(audit.events.map((e) => e.action)).toContain('session.spawned');
    expect(prisma.sessions).toHaveLength(1);
    expect(prisma.sessions[0]?.status).toBe('running');
    // AC2: spawn is a state change — it emits session.status.changed (running).
    expect(realtime.events).toEqual([
      { type: 'session.status.changed', data: expect.objectContaining({ status: 'running', hostId, projectId }) },
    ]);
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
      fakeRealtime().service,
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
  it('marks the row failed + audits + 502 + emits when the Agent cannot start the session', async () => {
    const prisma = fakePrisma();
    const audit = fakeAudit();
    const realtime = fakeRealtime();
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
      realtime.service,
    );

    await expect(svc.spawn(OP, { hostId, projectId, mode: 'normal' })).rejects.toThrow(
      BadGatewayException,
    );
    expect(prisma.sessions[0]?.status).toBe('failed');
    expect(audit.events.map((e) => e.action)).toContain('session.spawn_failed');
    expect(realtime.events.at(-1)?.data.status).toBe('failed');
  });
});

describe('SessionsService list/get/terminate/reconcile (Story 2.3)', () => {
  const hostId = id.host.generate();
  const projectId = id.project.generate();

  function make(
    seed: Partial<SessionRow>[],
    connOpts: Parameters<typeof fakeConnections>[0] = { live: true },
  ) {
    const prisma = fakePrisma(seed);
    const conns = fakeConnections(connOpts);
    const audit = fakeAudit();
    const realtime = fakeRealtime();
    const svc = new SessionsService(
      prisma.service,
      fakeRegistry(hostSummary('reachable')),
      conns.service,
      fakeSafety(null),
      audit.service,
      env(5),
      realtime.service,
    );
    return { svc, prisma, conns, audit, realtime };
  }

  // ---- AC1 list / get -----------------------------------------------------
  it('AC1: list returns the operator sessions (running + finished), excludes other operators', async () => {
    const { svc } = make([
      { operatorId: OP, status: 'running' },
      { operatorId: OP, status: 'terminated', endedAt: new Date('2026-06-08T12:00:00.000Z') },
      { operatorId: 'op_other', status: 'running' },
    ]);
    const list = await svc.list(OP);
    expect(list).toHaveLength(2);
    expect(list.map((s) => s.status).sort()).toEqual(['running', 'terminated']);
    expect(list.find((s) => s.status === 'terminated')?.endedAt).toBe('2026-06-08T12:00:00.000Z');
  });

  it('get returns an owned session and 404s a foreign/absent id', async () => {
    const sid = id.session.generate();
    const { svc } = make([{ id: sid, operatorId: OP, status: 'running' }]);
    expect((await svc.get(OP, sid)).id).toBe(sid);
    await expect(svc.get('op_other', sid)).rejects.toThrow(NotFoundException);
    await expect(svc.get(OP, id.session.generate())).rejects.toThrow(NotFoundException);
  });

  // ---- AC4 terminate ------------------------------------------------------
  it('AC4: terminate a running session → agent commanded, row terminated + endedAt, audit + emit', async () => {
    const sid = id.session.generate();
    const { svc, prisma, conns, audit, realtime } = make([
      { id: sid, operatorId: OP, hostId, projectId, status: 'running' },
    ]);

    await svc.terminate(OP, sid);

    expect(conns.terminateCalls).toEqual([{ hostId, sessionId: sid }]);
    expect(prisma.sessions[0]?.status).toBe('terminated');
    expect(prisma.sessions[0]?.endedAt).toBeInstanceOf(Date);
    expect(audit.events).toContainEqual(expect.objectContaining({ action: 'session.terminated', target: sid }));
    expect(realtime.events.at(-1)?.data).toMatchObject({ sessionId: sid, status: 'terminated' });
  });

  it('AC4: terminating an already-terminal session → 409, agent NOT contacted', async () => {
    const sid = id.session.generate();
    const { svc, conns } = make([{ id: sid, operatorId: OP, hostId, status: 'exited' }]);
    await expect(svc.terminate(OP, sid)).rejects.toThrow(ConflictException);
    expect(conns.terminateCalls).toHaveLength(0);
  });

  it('terminate records the Agent-reported exitedAt as endedAt (not a local clock)', async () => {
    const sid = id.session.generate();
    const exitedAt = '2026-06-08T09:30:00.000Z';
    const { svc, prisma } = make([{ id: sid, operatorId: OP, hostId, status: 'running' }], {
      live: true,
      terminate: () => Promise.resolve({ exitedAt, exitCode: null }),
    });
    await svc.terminate(OP, sid);
    expect(prisma.sessions[0]?.endedAt?.toISOString()).toBe(exitedAt);
  });

  it('terminate of a session the Agent is not tracking → 409 (not 502)', async () => {
    const sid = id.session.generate();
    const { svc, prisma } = make([{ id: sid, operatorId: OP, hostId, status: 'spawning' }], {
      live: true,
      terminate: () => Promise.reject(new AgentCommandError('session is not running')),
    });
    await expect(svc.terminate(OP, sid)).rejects.toThrow(ConflictException);
    expect(prisma.sessions[0]?.status).toBe('spawning'); // row left untouched
  });

  it('terminate does not clobber a row that reached terminal concurrently (race guard)', async () => {
    const sid = id.session.generate();
    // The Agent ack returns, but the row is already `exited` (a concurrent
    // reconcile won the race) by the time the guarded write runs.
    const { svc, prisma, audit } = make([{ id: sid, operatorId: OP, hostId, status: 'running' }], {
      live: true,
      terminate: () => {
        const row = prisma.sessions.find((r) => r.id === sid);
        if (row) row.status = 'exited';
        return Promise.resolve({ exitedAt: '2026-06-08T12:00:00.000Z', exitCode: null });
      },
    });
    await svc.terminate(OP, sid);
    expect(prisma.sessions[0]?.status).toBe('exited'); // not overwritten to terminated
    expect(audit.events).not.toContainEqual(
      expect.objectContaining({ action: 'session.terminated' }),
    );
  });

  it('AC4: terminate with no live agent → 409 naming the host; row left active', async () => {
    const sid = id.session.generate();
    const { svc, prisma } = make([{ id: sid, operatorId: OP, hostId, status: 'running' }], { live: false });
    await expect(
      svc.terminate(OP, sid).catch((e: ConflictException) => {
        throw new Error((e.getResponse() as { detail: string }).detail);
      }),
    ).rejects.toThrow(/unreachable/);
    expect(prisma.sessions[0]?.status).toBe('running');
  });

  it('terminate a foreign/absent session → 404', async () => {
    const { svc } = make([{ id: id.session.generate(), operatorId: OP, status: 'running' }]);
    await expect(svc.terminate(OP, id.session.generate())).rejects.toThrow(NotFoundException);
  });

  // ---- AC2 reconcile ------------------------------------------------------
  it('AC2: reconcile marks an active session absent from the live set as exited + emits', async () => {
    const gone = id.session.generate();
    const alive = id.session.generate();
    const { svc, prisma, audit, realtime } = make([
      { id: gone, operatorId: OP, hostId, status: 'running' },
      { id: alive, operatorId: OP, hostId, status: 'running' },
    ]);

    await svc.reconcile(hostId, [alive]);

    const goneRow = prisma.sessions.find((r) => r.id === gone);
    const aliveRow = prisma.sessions.find((r) => r.id === alive);
    expect(goneRow?.status).toBe('exited');
    expect(goneRow?.endedAt).toBeInstanceOf(Date);
    expect(aliveRow?.status).toBe('running'); // still tracked → untouched
    expect(audit.events).toContainEqual(expect.objectContaining({ action: 'session.exited', target: gone }));
    expect(realtime.events.map((e) => e.data.sessionId)).toEqual([gone]);
  });

  it('AC2: reconcile never touches a terminal row even if absent from the live set', async () => {
    const term = id.session.generate();
    const { svc, prisma, realtime } = make([
      { id: term, operatorId: OP, hostId, status: 'terminated', endedAt: new Date('2026-06-08T00:00:00.000Z') },
    ]);
    await svc.reconcile(hostId, []);
    expect(prisma.sessions[0]?.status).toBe('terminated');
    expect(realtime.events).toHaveLength(0);
  });

  it('reconcile never flips a still-spawning session to exited (spawn race guard)', async () => {
    // A `spawning` row whose spawn round-trip has not landed yet is absent from
    // the Agent's live set, but reconcile must NOT touch it (the spawn path owns it).
    const spawning = id.session.generate();
    const { svc, prisma, realtime } = make([
      { id: spawning, operatorId: OP, hostId, status: 'spawning' },
    ]);
    await svc.reconcile(hostId, []);
    expect(prisma.sessions[0]?.status).toBe('spawning');
    expect(prisma.sessions[0]?.endedAt).toBeNull();
    expect(realtime.events).toHaveLength(0);
  });

  // ---- Story 2.5 hook-gate block/clear + context --------------------------
  describe('setBlocked / clearBlocked / findApprovalContext (Story 2.5)', () => {
    it('setBlocked flips a running session to blocked with a reason + emits', async () => {
      const sid = id.session.generate();
      const { svc, prisma, realtime } = make([{ id: sid, operatorId: OP, hostId, status: 'running' }]);

      const applied = await svc.setBlocked(sid, 'Awaiting approval: Bash: `npm test`');

      expect(applied).toBe(true);
      expect(prisma.sessions[0]).toMatchObject({ status: 'blocked', blockedReason: 'Awaiting approval: Bash: `npm test`' });
      expect(realtime.events).toEqual([
        { type: 'session.status.changed', data: expect.objectContaining({ sessionId: sid, status: 'blocked' }) },
      ]);
    });

    it('setBlocked is a no-op on a non-running session (terminate race guard)', async () => {
      const sid = id.session.generate();
      const { svc, prisma, realtime } = make([{ id: sid, operatorId: OP, hostId, status: 'terminated' }]);
      expect(await svc.setBlocked(sid, 'x')).toBe(false);
      expect(prisma.sessions[0]?.status).toBe('terminated');
      expect(realtime.events).toHaveLength(0);
    });

    it('clearBlocked returns a blocked session to running + clears the reason + emits', async () => {
      const sid = id.session.generate();
      const { svc, prisma, realtime } = make([
        { id: sid, operatorId: OP, hostId, status: 'blocked', blockedReason: 'Awaiting approval: x' },
      ]);

      await svc.clearBlocked(sid);

      expect(prisma.sessions[0]).toMatchObject({ status: 'running', blockedReason: null });
      expect(realtime.events).toEqual([
        { type: 'session.status.changed', data: expect.objectContaining({ sessionId: sid, status: 'running' }) },
      ]);
    });

    it('surfaces blockedReason in the summary (now a real column)', async () => {
      const sid = id.session.generate();
      const { svc } = make([
        { id: sid, operatorId: OP, hostId, status: 'blocked', blockedReason: 'Awaiting approval: y' },
      ]);
      const summary = await svc.get(OP, sid);
      expect(summary.status).toBe('blocked');
      expect(summary.blockedReason).toBe('Awaiting approval: y');
    });

    it('findApprovalContext resolves owner/project/host for any id (not operator-scoped)', async () => {
      const sid = id.session.generate();
      const { svc } = make([{ id: sid, operatorId: OP, hostId, projectId, status: 'running' }]);
      const ctx = await svc.findApprovalContext(sid);
      expect(ctx).toEqual({ operatorId: OP, hostId, projectId, status: 'running' });
      expect(await svc.findApprovalContext(id.session.generate())).toBeNull();
    });
  });
});
