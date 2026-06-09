import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@deckhand/db';
import {
  type HostCreateRequest,
  type HostReachability,
  type HostSummary,
  type RemoteDesktopType,
  id,
} from '@deckhand/contracts';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';

interface HostRow {
  id: string;
  name: string;
  address: string;
  reachability: string;
  agentId: string | null;
  lastSeenAt: Date | null;
  remoteDesktopType: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toSummary(row: HostRow): HostSummary {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    reachability: row.reachability as HostReachability,
    agentId: row.agentId,
    lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
    remoteDesktopType: row.remoteDesktopType as RemoteDesktopType | null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Host registry (FR-3; Story 1.6). The operator registers a Dev VM by name +
 * address; the registry records reachability + Per-Host Agent association and
 * surfaces health. The Agent and its live connectivity are Epic 2 (FR-4) — in v1
 * `reachability` defaults to "unknown" and `agentId`/`lastSeenAt` stay null until
 * an Agent connects. Issue/delete are audited; unknown ids are refused with an
 * RFC 9457 body (AC3), never a silent no-op.
 */
@Injectable()
export class HostsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Register a Dev VM. Name must be unique per operator. */
  async create(operatorId: string, input: HostCreateRequest): Promise<HostSummary> {
    const existing = await this.prisma.client.host.findFirst({
      where: { operatorId, name: input.name },
    });
    if (existing) {
      throw new ConflictException(
        problem(409, 'Conflict', 'A host with that name is already registered.'),
      );
    }
    const hostId = id.host.generate();
    let row;
    try {
      row = await this.prisma.client.host.create({
        data: { id: hostId, operatorId, name: input.name, address: input.address },
      });
    } catch (err) {
      // The pre-check above wins the common case; the `@@unique([operatorId, name])`
      // constraint is the backstop for a concurrent same-name create (TOCTOU).
      // Map it to the same 409 rather than leaking a raw 500 (AC3 — clear reason).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(
          problem(409, 'Conflict', 'A host with that name is already registered.'),
        );
      }
      throw err;
    }
    await this.audit.record({
      actor: operatorId,
      action: 'host.created',
      target: hostId,
      metadata: { name: input.name },
    });
    return toSummary(row);
  }

  /** List the operator's hosts, newest first. */
  async list(operatorId: string): Promise<HostSummary[]> {
    const rows = await this.prisma.client.host.findMany({
      where: { operatorId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toSummary);
  }

  /** Resolve a single host, or refuse with 404 (AC3). */
  async get(operatorId: string, hostId: string): Promise<HostSummary> {
    const row = await this.prisma.client.host.findFirst({ where: { id: hostId, operatorId } });
    if (!row) {
      throw new NotFoundException(problem(404, 'Not Found', 'No such host.'));
    }
    return toSummary(row);
  }

  /**
   * Mark a host reachable because a Per-Host Agent registered (FR-4, AC4; Story
   * 2.1). Records the connection's `agt_` id and stamps `lastSeenAt`. Writes the
   * Story-1.6 columns that were read-only until an Agent connected. Callers
   * (AgentsService) validate host ownership via {@link get} BEFORE calling this,
   * so the update is keyed by id alone. `remoteDesktopType` is the capability the
   * Agent declared in its reportHealth reply (Story 2.6) — `null` clears it.
   */
  async markReachable(
    hostId: string,
    agentId: string,
    remoteDesktopType: RemoteDesktopType | null = null,
  ): Promise<HostSummary> {
    try {
      const row = await this.prisma.client.host.update({
        where: { id: hostId },
        data: { reachability: 'reachable', agentId, lastSeenAt: new Date(), remoteDesktopType },
      });
      return toSummary(row);
    } catch (err) {
      // The host can be deleted between the caller's ownership `get()` and this
      // write (TOCTOU). Surface it as a 404 the gateway can close on, never a 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new NotFoundException(problem(404, 'Not Found', 'No such host.'));
      }
      throw err;
    }
  }

  /**
   * Mark a host unreachable because its Agent channel dropped (NFR-5; Story 2.1).
   * **Compare-and-set on `agentId`**: only the connection that currently owns the
   * host may flip it, so a stale teardown from an old socket can never down a host
   * a newer connection just re-registered (reconnect-churn flap). Clears `agentId`
   * but preserves `lastSeenAt`. Returns the updated summary, or `null` when the
   * write was a no-op (a newer agent owns the host, or it was deleted mid-session).
   */
  async markUnreachable(hostId: string, agentId: string): Promise<HostSummary | null> {
    const current = await this.prisma.client.host.findFirst({ where: { id: hostId } });
    if (!current || current.agentId !== agentId) return null; // stale connection or gone
    try {
      const row = await this.prisma.client.host.update({
        where: { id: hostId },
        data: { reachability: 'unreachable', agentId: null },
      });
      return toSummary(row);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') return null;
      throw err;
    }
  }

  /**
   * Bump `lastSeenAt` on a health tick without changing reachability (Story 2.1).
   * Also refreshes the host's remote-desktop capability from the Agent's
   * reportHealth declaration (Story 2.6) so a host that gains/loses its VNC server
   * tracks within one poll interval; `null` clears it.
   */
  async recordHealthTick(
    hostId: string,
    remoteDesktopType: RemoteDesktopType | null = null,
  ): Promise<void> {
    try {
      await this.prisma.client.host.update({
        where: { id: hostId },
        data: { lastSeenAt: new Date(), remoteDesktopType },
      });
    } catch (err) {
      // A host deleted mid-session is a no-op tick, NOT an error — never let it
      // surface as an unhandled rejection that the poll loop would misread as
      // "agent unhealthy".
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') return;
      throw err;
    }
  }

  /**
   * Deregister a host. Refuses (409) if the host is bound to any project — the
   * operator must unbind first so a project never dangles a missing host
   * (mirrors the DB `onDelete: Restrict`). 404 if the host is unknown.
   */
  async remove(operatorId: string, hostId: string): Promise<void> {
    const row = await this.prisma.client.host.findFirst({ where: { id: hostId, operatorId } });
    if (!row) {
      throw new NotFoundException(problem(404, 'Not Found', 'No such host.'));
    }
    const bound = await this.prisma.client.projectHost.count({ where: { hostId } });
    if (bound > 0) {
      throw new ConflictException(
        problem(409, 'Conflict', 'Host is bound to one or more projects; unbind them first.'),
      );
    }
    try {
      await this.prisma.client.host.delete({ where: { id: hostId } });
    } catch (err) {
      // The bound-count pre-check wins the common case; the FK `onDelete: Restrict`
      // is the backstop for a project that binds this host between the count and
      // the delete (TOCTOU). Map it to the same 409 rather than a raw 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        throw new ConflictException(
          problem(409, 'Conflict', 'Host is bound to one or more projects; unbind them first.'),
        );
      }
      throw err;
    }
    await this.audit.record({ actor: operatorId, action: 'host.deleted', target: hostId });
  }
}
