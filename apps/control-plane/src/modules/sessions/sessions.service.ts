import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@deckhand/db';
import {
  id,
  type SessionMode,
  type SessionSpawnRequest,
  type SessionStatus,
  type SessionStatusChanged,
  type SessionSummary,
} from '@deckhand/contracts';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';
import { RealtimeGateway } from '../realtime/realtime.gateway.js';
import {
  AgentCommandError,
  AgentConnectionRegistry,
  NoLiveAgentError,
} from '../agents/agent-connection.registry.js';
import { RegistryService } from '../projects/registry.service.js';
import { SafetyService } from '../safety/safety.service.js';

interface SessionRow {
  id: string;
  operatorId?: string;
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

function toSummary(row: SessionRow): SessionSummary {
  return {
    id: row.id,
    hostId: row.hostId,
    projectId: row.projectId,
    mode: row.mode as SessionMode,
    status: row.status as SessionStatus,
    agentPid: row.agentPid,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    // Driven by Story 2.5's hook-gating: set when a gate blocks, cleared on resolve.
    blockedReason: row.blockedReason ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The session context the co-pilot module needs to surface a hook-gate (Story 2.5). */
export interface SessionApprovalContext {
  operatorId: string;
  hostId: string;
  projectId: string;
  status: string;
}

/**
 * Active = counts against the per-project cap and is protected from reconcile.
 * `blocked` is alive (the process is waiting on the human), so it counts too.
 */
const ACTIVE_STATUSES = ['spawning', 'running', 'blocked'] as const;
/**
 * Reconcilable = active sessions the Agent is expected to be tracking. `spawning`
 * is deliberately EXCLUDED: between the DB insert and the `spawnSession` round-trip
 * completing, the Agent does not yet know the id, so a reconcile sweep would
 * falsely flip a still-spawning session to `exited`. A failed/hung spawn is owned
 * by the spawn path (→ `failed`), not reconcile.
 */
const RECONCILABLE_STATUSES = ['running', 'blocked'] as const;
/** Terminal = no further transitions; terminate/reconcile must not touch these. */
const TERMINAL_STATUSES = ['terminated', 'exited', 'failed'] as const;

/** Internal signal: the per-project cap is reached (mapped to a 409 by the caller). */
class SessionCapReachedError extends Error {
  constructor(public readonly cap: number) {
    super('session cap reached');
  }
}

/**
 * Session control (FR-5; Story 2.2 spawn). The Control Plane is the source of truth
 * and the orchestrator: it resolves the host+project, refuses fast (unreachable /
 * unattended-without-envelope / cap), mints the `ses_` id, persists the row, then
 * commands the host's Agent to start the process via the typed `spawnSession` MCP
 * tool (AC5 — no arbitrary-command path). 2.3 adds list/attach/terminate + events.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: RegistryService,
    private readonly connections: AgentConnectionRegistry,
    private readonly safety: SafetyService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
    private readonly realtime: RealtimeGateway,
  ) {}

  /**
   * Fan a Session lifecycle transition out to the connected browser clients
   * (UX-DR3/DR5/DR20, AC2). Every method that changes a row's status calls this
   * so the single-pane Sessions view reflects events without polling.
   */
  private emit(row: SessionRow): void {
    const data: SessionStatusChanged = {
      sessionId: row.id,
      status: row.status as SessionStatus,
      hostId: row.hostId,
      projectId: row.projectId,
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    };
    this.realtime.broadcast('session.status.changed', data);
  }

  /**
   * Spawn a Coding-Agent session. Ordered gate (refuse-fast, before the Agent is
   * contacted): (1) resolve host+project [FR-3, 404]; (2) reachability [AC3, the
   * live connection is authoritative]; (3) unattended → active Safety Envelope
   * [AC2]; (4) per-project cap enforced in a serializable tx + persist `spawning`
   * [AC4]; (5) command the Agent OUTSIDE the tx and confirm `running` [AC1], or
   * mark `failed` and surface a 502.
   */
  async spawn(operatorId: string, input: SessionSpawnRequest): Promise<SessionSummary> {
    const { hostId, projectId, mode } = input;

    // 1 — resolve: unknown host/project or an unbound pair is refused (404).
    const { host } = await this.registry.resolve(operatorId, hostId, projectId);

    // 2 — reachability (AC3): the live MCP connection is authoritative (the
    // Host.reachability column can lag a drop). No live agent → refuse now, never
    // queue.
    const live = this.connections.get(hostId);
    if (!live || host.reachability !== 'reachable') {
      throw new ConflictException(
        problem(409, 'Host unreachable', `${hostId} unreachable — spawn refused.`),
      );
    }

    // 3 — safety gate (AC2): an unattended (skip-permissions) session requires an
    // active Safety Envelope. A normal session skips this entirely.
    if (mode === 'unattended') {
      const envelope = await this.safety.getActiveEnvelope(projectId);
      if (!envelope) {
        throw new ConflictException(
          problem(
            409,
            'Safety Envelope required',
            `Unattended session requires an active Safety Envelope for project ${projectId}; ` +
              `none is active (the Safety Envelope ships in Epic 5).`,
          ),
        );
      }
    }

    // 4 — per-project cap + persist (AC4). Serializable isolation closes the
    // count→insert TOCTOU window (Prisma offers no easy row lock). `spawning` rows
    // count as active so concurrent spawns can't both slip past the cap.
    const sessionId = id.session.generate();
    const cap = this.env.sessionsMaxPerProject;
    try {
      await this.prisma.client.$transaction(
        async (tx) => {
          const active = await tx.session.count({
            where: { projectId, status: { in: [...ACTIVE_STATUSES] } },
          });
          if (active >= cap) {
            throw new SessionCapReachedError(cap);
          }
          await tx.session.create({
            data: { id: sessionId, operatorId, hostId, projectId, mode, status: 'spawning' },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (err) {
      if (err instanceof SessionCapReachedError) {
        throw new ConflictException(
          problem(
            409,
            'Session cap reached',
            `Project ${projectId} has reached its concurrent-session cap of ${err.cap}.`,
          ),
        );
      }
      // A serializable count→insert that loses the commit race aborts with P2034
      // (write conflict / deadlock). The cap invariant is preserved (no over-cap
      // insert); surface it as a clean retryable 409 rather than leaking a raw 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') {
        throw new ConflictException(
          problem(
            409,
            'Spawn conflict',
            `A concurrent spawn for project ${projectId} conflicted; retry the request.`,
          ),
        );
      }
      throw err;
    }

    // 5 — command the Agent OUTSIDE the transaction (never hold a tx across network
    // I/O). On success confirm `running` + record pid/startedAt; on failure mark
    // `failed` (the row stays as an audit trail) and surface a 502.
    try {
      const { pid, startedAt } = await this.connections.spawnSession(hostId, {
        sessionId,
        projectId,
        mode,
      });
      const row = await this.prisma.client.session.update({
        where: { id: sessionId },
        // `endedAt: null` upholds the invariant "endedAt is set iff terminal" — a
        // row confirmed `running` must never carry a stale terminal timestamp.
        data: { status: 'running', agentPid: pid, startedAt: new Date(startedAt), endedAt: null },
      });
      await this.audit.record({
        actor: operatorId,
        action: 'session.spawned',
        target: sessionId,
        metadata: { hostId, projectId, mode, pid },
      });
      this.emit(row as SessionRow);
      this.logger.log(`session ${sessionId} spawned on host ${hostId} (${mode})`);
      return toSummary(row as SessionRow);
    } catch (err) {
      const failed = await this.prisma.client.session
        .update({ where: { id: sessionId }, data: { status: 'failed' } })
        .catch(() => undefined);
      await this.audit
        .record({
          actor: operatorId,
          action: 'session.spawn_failed',
          target: sessionId,
          metadata: { hostId, projectId, mode, reason: (err as Error).message },
        })
        .catch(() => undefined);
      if (failed) this.emit(failed as SessionRow);
      throw new BadGatewayException(
        problem(502, 'Spawn failed', `The Agent could not start the session.`),
      );
    }
  }

  /**
   * List the operator's sessions — running + finished (AC1). Newest-first; the
   * awaiting-first sort is a presentation concern handled in the web pane. Single
   * operator model: every session belongs to the one operator (scope by id).
   */
  async list(operatorId: string): Promise<SessionSummary[]> {
    const rows = await this.prisma.client.session.findMany({
      where: { operatorId },
      orderBy: { createdAt: 'desc' },
    });
    return (rows as SessionRow[]).map(toSummary);
  }

  /**
   * Resolve a single owned session (AC1 attach surface). The live PTY attach is
   * Story 2.4; here "attach" is resolving the record. A foreign/absent id is a
   * 404 — never a cross-operator leak.
   */
  async get(operatorId: string, sessionId: string): Promise<SessionSummary> {
    const row = await this.prisma.client.session.findFirst({ where: { id: sessionId, operatorId } });
    if (!row) {
      throw new NotFoundException(problem(404, 'No such session', `${sessionId} not found.`));
    }
    return toSummary(row as SessionRow);
  }

  /**
   * Terminate a running session (AC4). Resolve+own (404) → reject if already
   * terminal (409, idempotency) → command the host's Agent over the typed
   * `terminateSession` tool (no live agent → 409 naming the host; reconcile clears
   * it when the host returns) → record `terminated` + `endedAt`, audit, emit.
   */
  async terminate(operatorId: string, sessionId: string): Promise<void> {
    const row = (await this.prisma.client.session.findFirst({
      where: { id: sessionId, operatorId },
    })) as SessionRow | null;
    if (!row) {
      throw new NotFoundException(problem(404, 'No such session', `${sessionId} not found.`));
    }
    if ((TERMINAL_STATUSES as readonly string[]).includes(row.status)) {
      throw new ConflictException(
        problem(409, 'Session not running', `${sessionId} is already ${row.status}.`),
      );
    }

    let exitedAt: string;
    try {
      ({ exitedAt } = await this.connections.terminateSession(row.hostId, sessionId));
    } catch (err) {
      if (err instanceof NoLiveAgentError) {
        throw new ConflictException(
          problem(
            409,
            'Host unreachable',
            `${row.hostId} unreachable — cannot terminate ${sessionId} now; ` +
              `it will be reconciled when its host reconnects.`,
          ),
        );
      }
      // The Agent reports it is not tracking this id — e.g. a `spawning` session
      // whose spawn round-trip has not landed yet, or one that exited a beat ago.
      // That is a state conflict (409), not an Agent/transport fault (502).
      if (err instanceof AgentCommandError) {
        throw new ConflictException(
          problem(409, 'Session not running', `${sessionId} is not running on ${row.hostId}.`),
        );
      }
      throw new BadGatewayException(
        problem(502, 'Terminate failed', `The Agent could not terminate the session.`),
      );
    }

    // Guard the write on a still-non-terminal status so a concurrent reconcile /
    // second terminate cannot be clobbered (last-write-wins). `endedAt` records the
    // Agent-reported exit time, not a fresh local clock.
    const { count } = await this.prisma.client.session.updateMany({
      where: { id: sessionId, status: { notIn: [...TERMINAL_STATUSES] } },
      data: { status: 'terminated', endedAt: new Date(exitedAt) },
    });
    if (count === 0) {
      // Lost the race — the row reached a terminal state concurrently. The Agent
      // was still signalled (intent honoured); reflect the authoritative state.
      const current = (await this.prisma.client.session.findFirst({
        where: { id: sessionId },
      })) as SessionRow | null;
      if (current) this.emit(current);
      this.logger.log(
        `session ${sessionId} already terminal at terminate — left as ${current?.status ?? 'unknown'}`,
      );
      return;
    }
    const updated = (await this.prisma.client.session.findFirst({
      where: { id: sessionId },
    })) as SessionRow;
    await this.audit.record({
      actor: operatorId,
      action: 'session.terminated',
      target: sessionId,
      metadata: { hostId: row.hostId, projectId: row.projectId, exitedAt },
    });
    this.emit(updated);
    this.logger.log(`session ${sessionId} terminated on host ${row.hostId}`);
  }

  /**
   * Reconcile a host's sessions against the Agent's live set (AC2, NFR-5). Any
   * reconcilable session (`running`/`blocked`) the Agent no longer tracks has ended
   * → mark `exited` + `endedAt`, audit, emit. `spawning` is excluded (the Agent is
   * not expected to track an in-flight spawn — see RECONCILABLE_STATUSES); terminal
   * rows are never touched. Best-effort per row — a single failure is logged, never
   * thrown (the caller is the health-poll loop, which must not break).
   */
  async reconcile(hostId: string, liveSessionIds: string[]): Promise<void> {
    const live = new Set(liveSessionIds);
    const rows = (await this.prisma.client.session.findMany({
      where: { hostId, status: { in: [...RECONCILABLE_STATUSES] } },
    })) as SessionRow[];
    for (const row of rows) {
      if (live.has(row.id)) continue;
      try {
        // Guard on a still-non-terminal status so a concurrent terminate cannot be
        // clobbered (last-write-wins); skip the emit if we lost the race.
        const { count } = await this.prisma.client.session.updateMany({
          where: { id: row.id, status: { notIn: [...TERMINAL_STATUSES] } },
          data: { status: 'exited', endedAt: new Date() },
        });
        if (count === 0) continue;
        const updated = (await this.prisma.client.session.findFirst({
          where: { id: row.id },
        })) as SessionRow;
        await this.audit.record({
          actor: 'system',
          action: 'session.exited',
          target: row.id,
          metadata: { hostId },
        });
        this.emit(updated);
      } catch (err) {
        this.logger.warn(`reconcile of session ${row.id} failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Resolve the owner/project/host/status for a session a hook-gate fired on
   * (FR-13 / AR-17; Story 2.5). The Agent is trusted to name a real session id, so
   * this is NOT operator-scoped (unlike {@link get}); returns null for an unknown
   * id so the co-pilot can fail-closed.
   */
  async findApprovalContext(sessionId: string): Promise<SessionApprovalContext | null> {
    const row = (await this.prisma.client.session.findFirst({
      where: { id: sessionId },
    })) as SessionRow | null;
    if (!row || row.operatorId == null) return null;
    return { operatorId: row.operatorId, hostId: row.hostId, projectId: row.projectId, status: row.status };
  }

  /**
   * Mark a `running` session `blocked` on a hook-gate, recording the inline prompt
   * (Story 2.5, AC2). Guarded on `running` so a concurrent terminate/exit isn't
   * clobbered; emits `session.status.changed` so the tile reflects it. Returns
   * whether the transition applied.
   */
  async setBlocked(sessionId: string, reason: string): Promise<boolean> {
    const { count } = await this.prisma.client.session.updateMany({
      where: { id: sessionId, status: 'running' },
      data: { status: 'blocked', blockedReason: reason },
    });
    if (count === 0) return false;
    const row = (await this.prisma.client.session.findFirst({ where: { id: sessionId } })) as SessionRow;
    this.emit(row);
    return true;
  }

  /**
   * Clear a hook-gate block, returning the session to `running` (Story 2.5). Guarded
   * on `blocked` (a terminate/exit that won the race wins); emits the transition.
   */
  async clearBlocked(sessionId: string): Promise<void> {
    const { count } = await this.prisma.client.session.updateMany({
      where: { id: sessionId, status: 'blocked' },
      data: { status: 'running', blockedReason: null },
    });
    if (count === 0) return;
    const row = (await this.prisma.client.session.findFirst({ where: { id: sessionId } })) as SessionRow;
    this.emit(row);
  }
}
