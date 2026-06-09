import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { RawData, WebSocket } from 'ws';
import type { SessionStatus } from '@deckhand/contracts';
import { AuditService } from '../../common/audit.service.js';
import { authenticateWs } from '../../common/ws-auth.js';
import { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import { ApiTokenService } from '../auth/api-token.service.js';
import { SessionService } from '../auth/session.service.js';
import { HostsService } from '../hosts/hosts.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { type BufferedFrame, DesktopRelayService } from './desktop-relay.service.js';

export const BROWSER_DESKTOP_PATH = '/api/v1/remote-desktop';

const CLOSE_BAD_REQUEST = 4400;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_NOT_FOUND = 4404;
const CLOSE_UNAVAILABLE = 4409;
/** A prior attach superseded by a newer one — fatal for the old client (no retry). */
const CLOSE_SUPERSEDED = 4409;

/** A session must have a live host to attach a desktop — running or blocked-on-human. */
const ATTACHABLE: ReadonlySet<SessionStatus> = new Set<SessionStatus>(['running', 'blocked']);

/**
 * The operator's browser remote-desktop WS surface (FR-8, AR-12; Story 2.6).
 * Mounted at `/api/v1/remote-desktop`, it mirrors {@link BrowserTerminalGateway}:
 * authenticate the handshake with the SAME dual-guard as the terminal (operator
 * cookie or scoped token), authorize `sessions:attach` for a token (AC2 — the
 * desktop reuses the terminal's scope, no new authority), resolve + own the
 * `?sessionId=` (404 on a foreign/absent id — never a leak), and — the
 * desktop-specific gate — REFUSE if the session's host advertises no remote
 * desktop (AC3 server-side; the web also hides the pane). It then signals the
 * host's Agent to open the VNC stream (typed `openDesktopStream` MCP tool — CP
 * stays the MCP client) and registers the socket with the relay under the
 * returned `streamId`. The raw RFB stream then flows browser ⇄ relay ⇄ Agent
 * dial-back.
 */
@WebSocketGateway({ path: BROWSER_DESKTOP_PATH })
export class BrowserDesktopGateway implements OnGatewayConnection {
  private readonly logger = new Logger('BrowserDesktopGateway');
  /** The current desktop attach socket per session — newest wins (a reattach is
   * the same operator re-attaching: reload / reconnect / dev StrictMode remount). */
  private readonly attached = new Map<string, WebSocket>();

  constructor(
    private readonly sessions: SessionService,
    private readonly tokens: ApiTokenService,
    private readonly sessionsService: SessionsService,
    private readonly hostsService: HostsService,
    private readonly connections: AgentConnectionRegistry,
    private readonly relay: DesktopRelayService,
    private readonly audit: AuditService,
  ) {}

  async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    // Capture any frames sent before the relay wires its listener (we await auth +
    // openDesktopStream below); replayed in order on register so nothing is lost.
    const early: BufferedFrame[] = [];
    const capture = (data: RawData, isBinary: boolean): void => void early.push({ data, isBinary });
    socket.on('message', capture);

    const principal = await authenticateWs(request, this.sessions, this.tokens);
    if (!principal) {
      socket.close(CLOSE_UNAUTHORIZED, 'unauthorized');
      return;
    }
    // A scoped token must carry `sessions:attach` (reused from the terminal, AC2);
    // an operator session is full authority.
    if (principal.kind === 'scoped-token' && !principal.scopes.includes('sessions:attach')) {
      socket.close(CLOSE_FORBIDDEN, 'insufficient scope');
      return;
    }

    const url = new URL(request.url ?? '/', 'http://localhost');
    const sessionId = url.searchParams.get('sessionId');
    if (!sessionId) {
      socket.close(CLOSE_BAD_REQUEST, 'sessionId required');
      return;
    }

    // Resolve + own the session (foreign/absent id → 404, never a leak).
    let hostId: string;
    let status: SessionStatus;
    try {
      const summary = await this.sessionsService.get(principal.operatorId, sessionId);
      hostId = summary.hostId;
      status = summary.status;
    } catch {
      socket.close(CLOSE_NOT_FOUND, 'no such session');
      return;
    }
    if (!ATTACHABLE.has(status)) {
      socket.close(CLOSE_UNAVAILABLE, `session is ${status} — no desktop to attach`);
      return;
    }

    // AC3 (server-side): refuse a desktop attach unless the host advertises a
    // VNC-renderable desktop. `null` = not configured; `rdp` is config-only in v1
    // (no gateway ships — Dev Notes RDP-scoping), so only `vnc` may open a stream.
    // The web also hides/placeholders the pane, but this stops a hand-crafted
    // attach to a non-VNC host with a clear reason (defense-in-depth).
    try {
      const host = await this.hostsService.get(principal.operatorId, hostId);
      if (host.remoteDesktopType !== 'vnc') {
        socket.close(CLOSE_UNAVAILABLE, 'host has no VNC remote desktop configured');
        return;
      }
    } catch {
      socket.close(CLOSE_NOT_FOUND, 'no such host');
      return;
    }

    // One live desktop per session, NEWEST WINS: supersede any prior attach (a
    // reattach is the same operator re-attaching — reload / reconnect / dev
    // StrictMode remount).
    const prior = this.attached.get(sessionId);
    if (prior && prior !== socket) {
      this.closeSocket(prior, CLOSE_SUPERSEDED, 'superseded by a newer remote-desktop attach');
    }
    this.attached.set(sessionId, socket);
    socket.on('close', () => {
      if (this.attached.get(sessionId) === socket) this.attached.delete(sessionId);
    });

    // Signal the host's Agent to open the VNC stream; it dials back to the relay.
    let streamId: string;
    try {
      ({ streamId } = await this.connections.openDesktopStream(hostId, sessionId));
    } catch {
      if (this.attached.get(sessionId) === socket) this.attached.delete(sessionId);
      socket.close(CLOSE_UNAVAILABLE, 'could not open remote desktop stream');
      return;
    }

    socket.off('message', capture);
    this.relay.registerBrowser(streamId, socket, principal.operatorId, early);
    await this.audit.record({
      actor: principal.operatorId,
      action: 'session.remoteDesktop.attached',
      target: sessionId,
      metadata: { hostId, streamId },
    });
  }

  private closeSocket(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // best-effort — a socket already closing throws
    }
  }
}
