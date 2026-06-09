import { Inject, Logger, Optional } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpReportHealth, type RemoteDesktopType } from '@deckhand/contracts';
import { extractBearer } from '../../common/principal.js';
import { withTimeout } from '../../common/with-timeout.js';
import { ApiTokenService } from '../auth/api-token.service.js';
import { AgentConnectionRegistry } from './agent-connection.registry.js';
import { AgentsService } from './agents.service.js';
import { SESSION_RECONCILER, type SessionReconciler } from './session-reconciler.js';
import { WsTunnelTransport } from './ws-tunnel-transport.js';

/** The Control Plane's MCP client identity + the dedicated agent WS path. */
const CONTROL_PLANE_MCP_VERSION = '0.0.0';
export const AGENT_WS_PATH = '/api/v1/agents/connect';
/** The scope a Per-Host Agent token MUST carry to open the channel (AC2). */
const AGENT_SCOPE = 'agents:connect';
/** How often the Control Plane polls the Agent's health (lastSeenAt bump, AC4). */
const HEALTH_POLL_MS = 15_000;
/** A single `reportHealth` round-trip that exceeds this is treated as a miss. */
const HEALTH_TIMEOUT_MS = 10_000;
/** Consecutive missed health polls tolerated before the channel is torn down. */
const MAX_MISSED_HEALTH = 3;

// WS close codes (4xxx application range).
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_REGISTRATION_FAILED = 4404;

/**
 * Upgrade-time guard (CSWSH defense, defense-in-depth). Per-Host Agents are
 * NON-browser clients and never send an `Origin` header, so any upgrade that
 * carries one is a cross-site WebSocket-hijack attempt and is rejected before the
 * handshake completes. Token validation needs DI and runs in
 * {@link AgentGateway.handleConnection} (which also audits every rejection, AC3).
 * Pure + exported so it is unit-testable.
 */
export function verifyAgentUpgrade(info: { origin?: string; req: IncomingMessage }): boolean {
  const origin = info.origin ?? info.req.headers.origin;
  return origin === undefined; // reject anything with a browser Origin
}

/**
 * Per-Host Agent gateway (FR-4, AR-7; Story 2.1). A SEPARATE WS surface from the
 * browser gateway (`/api/v1/ws`), mounted at `/api/v1/agents/connect`. The Agent
 * dials OUT here; the Control Plane is the MCP **client** over the accepted socket
 * (the Agent serves the tools — MCP role is independent of who dialled). Auth is
 * outbound-only and header-based:
 *  - the bearer rides the upgrade `Authorization` header (never `?token=`, which
 *    would leak the secret into proxy logs);
 *  - it must resolve to a live token carrying the `agents:connect` scope;
 *  - a browser `Origin` is rejected at the upgrade (CSWSH).
 * Every rejection is recorded to the append-only audit (AC3). On success the
 * Control Plane interacts with the VM ONLY via typed MCP tool calls — there is no
 * arbitrary-command path (AC5).
 */
@WebSocketGateway({ path: AGENT_WS_PATH, verifyClient: verifyAgentUpgrade })
export class AgentGateway implements OnGatewayConnection {
  private readonly logger = new Logger(AgentGateway.name);

  constructor(
    private readonly tokens: ApiTokenService,
    private readonly agents: AgentsService,
    private readonly connections: AgentConnectionRegistry,
    // Optional: SessionsModule binds this token (sessions depends on agents, not
    // the reverse — the token keeps the module graph acyclic). Absent in 2.1-only
    // wiring / unit tests of the reject paths.
    @Optional() @Inject(SESSION_RECONCILER) private readonly reconciler?: SessionReconciler,
  ) {}

  /**
   * Reconcile a host's sessions against the Agent's live set (AC2, NFR-5).
   * Best-effort: a probe failure (no live agent / timeout) or a reconcile error
   * is swallowed so it never trips the health-poll miss counter or tears down a
   * healthy session. Called on registration and on each successful health tick,
   * so a naturally-exited session is marked `exited` within one poll interval.
   */
  async reconcileHost(hostId: string): Promise<void> {
    if (!this.reconciler) return;
    try {
      const liveIds = await this.connections.listSessions(hostId);
      await this.reconciler.reconcile(hostId, liveIds);
    } catch (err) {
      this.logger.debug(`session reconcile for host ${hostId} skipped: ${(err as Error).message}`);
    }
  }

  async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    // A browser Origin should already have been rejected at verifyClient; refuse
    // (and audit) here too in case the upgrade guard is ever bypassed.
    if (request.headers.origin !== undefined) {
      await this.agents.recordRejection('anonymous', 'browser-origin');
      socket.close(CLOSE_FORBIDDEN, 'origin not allowed');
      return;
    }

    const bearer = extractBearer(request.headers.authorization);
    if (!bearer) {
      await this.agents.recordRejection('anonymous', 'missing-bearer');
      socket.close(CLOSE_UNAUTHORIZED, 'authorization required');
      return;
    }

    const principal = await this.tokens.validate(bearer);
    if (!principal) {
      await this.agents.recordRejection('anonymous', 'invalid-or-revoked-token');
      socket.close(CLOSE_UNAUTHORIZED, 'invalid token');
      return;
    }
    if (!principal.scopes.includes(AGENT_SCOPE)) {
      await this.agents.recordRejection(principal.operatorId, 'insufficient-scope');
      socket.close(CLOSE_FORBIDDEN, 'insufficient scope');
      return;
    }

    await this.runMcpSession(socket, principal);
  }

  /**
   * Drive the MCP session over the authenticated socket: connect the client, read
   * the registration handshake (the first `reportHealth` call), register the host,
   * then poll health on an interval and deregister on disconnect.
   */
  private async runMcpSession(
    socket: WebSocket,
    principal: { operatorId: string; tokenId: string },
  ): Promise<void> {
    const client = new Client({ name: 'deckhand-control-plane', version: CONTROL_PLANE_MCP_VERSION });
    let registered: { hostId: string; agentId: string } | null = null;
    let poll: ReturnType<typeof setInterval> | undefined = undefined;

    const teardown = (): void => {
      if (poll) clearInterval(poll);
      void client.close().catch(() => undefined);
      if (registered) {
        // Drop the live-command entry (CAS on agentId — a newer connection that
        // already re-registered this host is left intact), then deregister.
        this.connections.remove(registered.hostId, registered.agentId);
        void this.agents
          .deregister(principal.operatorId, registered.hostId, registered.agentId)
          .catch((err) => this.logger.warn(`deregister failed: ${(err as Error).message}`));
      }
    };
    socket.on('close', teardown);

    // Stage 1 — bring up the MCP session and read the registration handshake. A
    // failure here is a transport/handshake problem that was NOT audited yet, so
    // we record one `agent.rejected` and close.
    let health: { hostId: string; agentVersion: string; remoteDesktopType: RemoteDesktopType | null };
    try {
      await client.connect(new WsTunnelTransport(socket));
      health = await this.reportHealth(client);
    } catch (err) {
      this.logger.warn(`agent handshake failed: ${(err as Error).message}`);
      await this.agents.recordRejection(principal.operatorId, 'handshake-failed').catch(() => undefined);
      socket.close(CLOSE_REGISTRATION_FAILED, 'handshake failed');
      return;
    }

    // Stage 2 — register the declared host. `register()` audits its OWN rejection
    // on a host mismatch (AC3), so the gateway must NOT double-audit here.
    try {
      const { agentId } = await this.agents.register(principal, {
        hostId: health.hostId,
        agentVersion: health.agentVersion,
        remoteDesktopType: health.remoteDesktopType,
      });
      registered = { hostId: health.hostId, agentId };
      // Publish the live MCP client so SessionsService can command this host's
      // Agent (spawnSession). The registry is the authoritative liveness signal
      // for spawn (the Host.reachability column can lag a drop).
      this.connections.register(health.hostId, { client, agentId, operatorId: principal.operatorId });
      // Reconcile sessions that finished while this Agent was disconnected — the
      // operator's next list shows `exited`, not a stale `running` (AC2/AC3).
      void this.reconcileHost(health.hostId);
    } catch (err) {
      this.logger.warn(`agent registration rejected: ${(err as Error).message}`);
      socket.close(CLOSE_REGISTRATION_FAILED, 'registration failed');
      return;
    }

    // Stage 3 — poll health on an interval. A single slow/transient tick must not
    // tear down a healthy session, so we tolerate MAX_MISSED_HEALTH consecutive
    // misses and never let a slow tick stack on top of an in-flight one.
    let inFlight = false;
    let missed = 0;
    poll = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void this.reportHealth(client)
        .then((fresh) => {
          missed = 0;
          // Refresh capability on the same cadence — a host that gains/loses its
          // VNC server tracks within one poll interval (Story 2.6).
          return this.agents.recordHealth(health.hostId, fresh.remoteDesktopType);
        })
        // Reconcile on the same cadence so a naturally-exited session (Agent stayed
        // connected) is detected within one poll interval. `reconcileHost` swallows
        // its own errors, so it never increments the health-miss counter.
        .then(() => this.reconcileHost(health.hostId))
        .catch(() => {
          missed += 1;
          if (missed >= MAX_MISSED_HEALTH) {
            socket.close(CLOSE_REGISTRATION_FAILED, 'health poll failed');
          }
        })
        .finally(() => {
          inFlight = false;
        });
    }, HEALTH_POLL_MS);
  }

  /**
   * Call the Agent's typed `reportHealth` tool and validate its result (AC5). The
   * call is bounded by {@link HEALTH_TIMEOUT_MS} so a silent Agent can never hold
   * the registration await (or a poll tick) open indefinitely.
   */
  private async reportHealth(
    client: Client,
  ): Promise<{ hostId: string; agentVersion: string; remoteDesktopType: RemoteDesktopType | null }> {
    const result = await withTimeout(
      client.callTool({ name: mcpReportHealth.name, arguments: {} }),
      HEALTH_TIMEOUT_MS,
      'reportHealth timed out',
    );
    const health = mcpReportHealth.result.parse(result.structuredContent);
    // Flatten the Agent's `{ remoteDesktop: { type } | null }` capability to the
    // host-row column shape (Story 2.6); absent (pre-2.6 agent) ⇒ null.
    return {
      hostId: health.hostId,
      agentVersion: health.agentVersion,
      remoteDesktopType: health.remoteDesktop?.type ?? null,
    };
  }
}
