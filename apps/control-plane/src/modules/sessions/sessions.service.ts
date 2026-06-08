import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@deckhand/db';
import {
  id,
  type SessionMode,
  type SessionSpawnRequest,
  type SessionStatus,
  type SessionSummary,
} from '@deckhand/contracts';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';
import { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import { RegistryService } from '../projects/registry.service.js';
import { SafetyService } from '../safety/safety.service.js';

interface SessionRow {
  id: string;
  hostId: string;
  projectId: string;
  mode: string;
  status: string;
  agentPid: number | null;
  startedAt: Date | null;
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Active = counts against the per-project cap (in-flight or running). */
const ACTIVE_STATUSES = ['spawning', 'running'] as const;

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
  ) {}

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
        data: { status: 'running', agentPid: pid, startedAt: new Date(startedAt) },
      });
      await this.audit.record({
        actor: operatorId,
        action: 'session.spawned',
        target: sessionId,
        metadata: { hostId, projectId, mode, pid },
      });
      this.logger.log(`session ${sessionId} spawned on host ${hostId} (${mode})`);
      return toSummary(row);
    } catch (err) {
      await this.prisma.client.session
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
      throw new BadGatewayException(
        problem(502, 'Spawn failed', `The Agent could not start the session.`),
      );
    }
  }
}
