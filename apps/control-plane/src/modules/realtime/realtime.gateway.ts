import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import {
  type ConnectionAck,
  WS_CONTROL_ACK,
  WS_CONTROL_ERROR,
  type WsEnvelope,
  type WsEventName,
} from '@deckhand/contracts';
import { SESSION_COOKIE } from '../../common/cookies.js';
import { extractBearer, type Principal } from '../../common/principal.js';
import { problem } from '../../common/problem.js';
import { ApiTokenService } from '../auth/api-token.service.js';
import { SessionService } from '../auth/session.service.js';

const WS_VERSION = 1;
const WS_CLOSE_UNAUTHORIZED = 4401;
const WS_READY_OPEN = 1; // ws.WebSocket.OPEN

/**
 * The secure WebSocket surface (FR-9/AR-4, AC1). Mounted at `/api/v1/ws`, it
 * authenticates the handshake with the SAME dual-guard identities as REST —
 * operator session cookie or scoped bearer token (header or `?token=` for
 * browsers that cannot set WS headers). On failure it emits one RFC 9457 error
 * frame (in the shared `{ type, version, ts, data }` envelope) and closes; on
 * success it emits `connection.ack` and answers `ping` → `pong`.
 *
 * This is the secured SEAM only — domain event streams (`session.status.*`,
 * etc.) are produced by their owning modules in later epics, not here.
 */
@WebSocketGateway({ path: '/api/v1/ws' })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger('RealtimeGateway');
  /** Authenticated, acked browser sockets that receive domain-event broadcasts. */
  private readonly clients = new Set<WebSocket>();

  constructor(
    private readonly sessions: SessionService,
    private readonly tokens: ApiTokenService,
  ) {}

  /**
   * Fan a versioned FR-32 domain event out to every connected browser client
   * (single-pane live updates, UX-DR3/UX-DR20). Owning modules call this — e.g.
   * AgentsService emits `host.reachability.changed` when a host flips
   * reachable/unreachable so the Settings Registry state pill updates without a
   * refresh. Closed/closing sockets are skipped and pruned lazily.
   */
  broadcast(type: WsEventName, data: unknown): void {
    const payload = JSON.stringify({
      type,
      version: WS_VERSION,
      ts: new Date().toISOString(),
      data,
    } satisfies WsEnvelope);
    for (const client of this.clients) {
      if (client.readyState !== WS_READY_OPEN) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.send(payload);
      } catch {
        // A socket that errors between the readyState check and send() throws
        // synchronously; prune it but never let it starve the other clients.
        this.clients.delete(client);
      }
    }
  }

  async handleConnection(client: WebSocket, request: IncomingMessage): Promise<void> {
    const principal = await this.authenticate(request);
    if (!principal) {
      // Close only AFTER the error frame is flushed (send callback) — closing
      // synchronously can drop the frame under backpressure (AC1: emit one RFC
      // 9457 error frame, then close).
      this.send(
        client,
        WS_CONTROL_ERROR,
        problem(
          401,
          'Authentication required',
          'A valid operator session or scoped token is required.',
        ),
        () => client.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized'),
      );
      return;
    }

    const ack: ConnectionAck = { principalKind: principal.kind, scopes: principal.scopes };
    this.send(client, WS_CONTROL_ACK, ack);

    // Register for domain-event broadcasts (e.g. host.reachability.changed) and
    // prune on disconnect.
    this.clients.add(client);
    client.on('close', () => this.clients.delete(client));

    // Minimal bidirectional liveness — prove the channel both ways. Domain
    // streams are added by their owning modules later.
    client.on('message', (raw: unknown) => {
      try {
        const frame = JSON.parse(String(raw)) as { type?: unknown };
        if (frame.type === 'ping') this.send(client, 'pong', {});
      } catch {
        // Ignore non-JSON / malformed frames on this minimal surface.
      }
    });
  }

  private async authenticate(request: IncomingMessage): Promise<Principal | null> {
    const cookies = parseCookies(request.headers.cookie);
    const secret = cookies[SESSION_COOKIE];
    const session = secret ? await this.sessions.validate(secret) : null;
    if (session) {
      return { kind: 'operator-session', operatorId: session.operatorId, scopes: [], tokenId: null };
    }

    const url = new URL(request.url ?? '/', 'http://localhost');
    const bearer = extractBearer(request.headers.authorization) ?? url.searchParams.get('token');
    const token = bearer ? await this.tokens.validate(bearer) : null;
    if (token) {
      return {
        kind: 'scoped-token',
        operatorId: token.operatorId,
        scopes: token.scopes,
        tokenId: token.tokenId,
      };
    }
    return null;
  }

  private send(client: WebSocket, type: string, data: unknown, onSent?: () => void): void {
    const envelope: WsEnvelope = { type, version: WS_VERSION, ts: new Date().toISOString(), data };
    client.send(JSON.stringify(envelope), onSent);
  }
}

/** Parse a `Cookie` header into a name→value map (handshake has no cookie-parser). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}
