import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import {
  type AgentId,
  type HostReachabilityChanged,
  type RemoteDesktopType,
  id,
} from '@deckhand/contracts';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';
import { HostsService } from '../hosts/hosts.service.js';
import { RealtimeGateway } from '../realtime/realtime.gateway.js';

/** What an Agent declares about itself in its registration handshake (AC4). */
export interface AgentRegistration {
  hostId: string;
  agentVersion: string;
  /** Remote-desktop capability the Agent advertises (Story 2.6); `null` = none. */
  remoteDesktopType?: RemoteDesktopType | null;
}

/** The authenticated token principal behind an Agent connection. */
export interface AgentPrincipal {
  operatorId: string;
  tokenId: string | null;
}

/**
 * Agent connection lifecycle (FR-4; Story 2.1). Self-contained feature service:
 * it validates a registering Agent against the registry, flips the host's
 * reachability, audits every accept/reject (AC3, append-only), and emits
 * `host.reachability.changed` so the Settings Registry updates live (AC4).
 *
 * It performs NO socket/MCP I/O — the gateway owns the wire and calls these
 * methods — which keeps the trust-edge invariants unit-testable: every capability
 * is mediated by a typed MCP tool (AC5); there is no arbitrary-command path here.
 */
@Injectable()
export class AgentsService {
  private readonly logger = new Logger(AgentsService.name);

  constructor(
    private readonly hosts: HostsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /**
   * Register a connected Agent (AC4). The declared `hostId` MUST exist and be
   * owned by the token's operator — reusing {@link HostsService.get}'s ownership
   * check (404 on unknown/unowned). On success: mint an `agt_` id, mark the host
   * reachable, audit `agent.registered`, and broadcast the reachability change.
   * On a host mismatch: audit `agent.rejected` and throw (AC3) — the channel must
   * be closed by the caller.
   */
  async register(principal: AgentPrincipal, decl: AgentRegistration): Promise<{ agentId: AgentId }> {
    try {
      await this.hosts.get(principal.operatorId, decl.hostId);
    } catch {
      await this.recordRejection(principal.operatorId, 'unknown-or-unowned-host', decl.hostId);
      throw new UnauthorizedException(
        problem(401, 'Agent rejected', 'The declared host is unknown or not owned by this token.'),
      );
    }

    const agentId = id.agent.generate();
    const host = await this.hosts.markReachable(decl.hostId, agentId, decl.remoteDesktopType ?? null);
    await this.audit.record({
      actor: principal.operatorId,
      action: 'agent.registered',
      target: decl.hostId,
      metadata: { agentId, agentVersion: decl.agentVersion, tokenId: principal.tokenId },
    });
    this.emitReachability({
      hostId: decl.hostId,
      reachability: 'reachable',
      agentId,
      lastSeenAt: host.lastSeenAt,
    });
    this.logger.log(`agent ${agentId} registered host ${decl.hostId}`);
    return { agentId };
  }

  /**
   * Bump the host's last-contact timestamp on a health tick (no event), and
   * refresh the remote-desktop capability the Agent re-declared (Story 2.6).
   */
  async recordHealth(hostId: string, remoteDesktopType: RemoteDesktopType | null = null): Promise<void> {
    await this.hosts.recordHealthTick(hostId, remoteDesktopType);
  }

  /**
   * Deregister an Agent because its channel dropped (NFR-5). Marks the host
   * unreachable, audits `agent.disconnected`, and broadcasts the change so the
   * UI reflects the drop.
   */
  async deregister(operatorId: string, hostId: string, agentId: string): Promise<void> {
    const host = await this.hosts.markUnreachable(hostId, agentId);
    // No-op when a newer connection already owns the host (or it was deleted):
    // don't audit a disconnect or flap the reachability state a live agent holds.
    if (!host) return;
    await this.audit.record({
      actor: operatorId,
      action: 'agent.disconnected',
      target: hostId,
      metadata: { agentId },
    });
    this.emitReachability({
      hostId,
      reachability: 'unreachable',
      agentId: null,
      lastSeenAt: host.lastSeenAt,
    });
  }

  /**
   * Record a rejected/unauthenticated Agent attempt to the append-only audit
   * (AC3). `operatorId` is `'anonymous'` when the token never resolved.
   */
  async recordRejection(operatorId: string, reason: string, hostId?: string): Promise<void> {
    await this.audit.record({
      actor: operatorId,
      action: 'agent.rejected',
      target: hostId,
      metadata: { reason },
    });
  }

  private emitReachability(data: HostReachabilityChanged): void {
    this.realtime.broadcast('host.reachability.changed', data);
  }
}
