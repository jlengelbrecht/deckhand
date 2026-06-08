import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import type { SessionStatus } from '@deckhand/contracts';
import { AuditService } from '../../common/audit.service.js';
import { authenticateWs } from '../../common/ws-auth.js';
import { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import { ApiTokenService } from '../auth/api-token.service.js';
import { SessionService } from '../auth/session.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { TerminalRelayService } from './terminal-relay.service.js';

export const BROWSER_TERMINAL_PATH = '/api/v1/terminal';

const CLOSE_BAD_REQUEST = 4400;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_NOT_FOUND = 4404;
const CLOSE_UNAVAILABLE = 4409;

/** A session must have a live PTY to attach — running or blocked-on-human. */
const ATTACHABLE: ReadonlySet<SessionStatus> = new Set<SessionStatus>(['running', 'blocked']);

/**
 * The operator's browser terminal WS surface (FR-7, AC1; Story 2.4). Mounted at
 * `/api/v1/terminal`, it authenticates the handshake with the SAME dual-guard as
 * REST/realtime (operator cookie or scoped token), authorizes `sessions:attach`
 * for a token, resolves + owns the `?sessionId=` (404 on a foreign/absent id —
 * never a leak), signals the host's Agent to open the PTY stream (via the typed
 * `openTerminalStream` MCP tool — CP stays the MCP client), and registers the
 * socket with the relay under the returned `streamId`. The raw byte stream then
 * flows browser ⇄ relay ⇄ Agent dial-back. Auth/precondition failures close with
 * a 4xxx application code (the stream is raw bytes, not an enveloped protocol).
 */
@WebSocketGateway({ path: BROWSER_TERMINAL_PATH })
export class BrowserTerminalGateway implements OnGatewayConnection {
  private readonly logger = new Logger('BrowserTerminalGateway');
  /** Sessions with a live terminal attach — one browser per session (D2). */
  private readonly attachedSessions = new Set<string>();

  constructor(
    private readonly sessions: SessionService,
    private readonly tokens: ApiTokenService,
    private readonly sessionsService: SessionsService,
    private readonly connections: AgentConnectionRegistry,
    private readonly relay: TerminalRelayService,
    private readonly audit: AuditService,
  ) {}

  async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    const principal = await authenticateWs(request, this.sessions, this.tokens);
    if (!principal) {
      socket.close(CLOSE_UNAUTHORIZED, 'unauthorized');
      return;
    }
    // A scoped token must carry `sessions:attach`; an operator session is full authority.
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
      socket.close(CLOSE_UNAVAILABLE, `session is ${status} — no terminal to attach`);
      return;
    }

    // One browser per session (D2): a fresh `streamId` is minted per attach, so
    // the relay's per-stream guard can't catch a second concurrent attach to the
    // SAME session — reserve the sessionId here and reject the duplicate (4409).
    if (this.attachedSessions.has(sessionId)) {
      socket.close(CLOSE_UNAVAILABLE, 'session already has a terminal attached');
      return;
    }
    this.attachedSessions.add(sessionId);
    socket.on('close', () => this.attachedSessions.delete(sessionId));

    // Signal the host's Agent to open the PTY stream; it dials back to the relay.
    let streamId: string;
    try {
      ({ streamId } = await this.connections.openTerminalStream(hostId, sessionId));
    } catch {
      this.attachedSessions.delete(sessionId);
      socket.close(CLOSE_UNAVAILABLE, 'could not open terminal stream');
      return;
    }

    this.relay.registerBrowser(streamId, socket, principal.operatorId);
    await this.audit.record({
      actor: principal.operatorId,
      action: 'session.terminal.attached',
      target: sessionId,
      metadata: { hostId, streamId },
    });
  }
}
