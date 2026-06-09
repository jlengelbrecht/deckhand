import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { extractBearer } from '../../common/principal.js';
import { ApiTokenService } from '../auth/api-token.service.js';
import { verifyAgentUpgrade } from '../agents/agent-gateway.js';
import { type BufferedFrame, DesktopRelayService } from './desktop-relay.service.js';

export const AGENT_DESKTOP_PATH = '/api/v1/agents/remote-desktop';
/** Same scope the Agent presents to open its MCP channel (Story 2.1). */
const AGENT_SCOPE = 'agents:connect';

const CLOSE_BAD_REQUEST = 4400;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;

/**
 * The Agent desktop-ingest WS surface (FR-8, AR-12; Story 2.6). A SEPARATE path
 * from the MCP channel (`/api/v1/agents/connect`) and the terminal dial-back,
 * mounted at `/api/v1/agents/remote-desktop`. The Agent DIALS OUT here
 * (outbound-only, AC2) when the Control Plane signals `openDesktopStream`,
 * carrying the minted `streamId`. Auth mirrors the terminal dial-back: a browser
 * `Origin` is rejected at the upgrade (CSWSH); the bearer rides the
 * `Authorization` header (never `?token=`) and must carry `agents:connect`. On
 * success the socket is handed to the relay under its `streamId`, where it pairs
 * with the waiting browser socket (either arrival order).
 */
@WebSocketGateway({ path: AGENT_DESKTOP_PATH, verifyClient: verifyAgentUpgrade })
export class AgentDesktopGateway implements OnGatewayConnection {
  private readonly logger = new Logger('AgentDesktopGateway');

  constructor(
    private readonly tokens: ApiTokenService,
    private readonly relay: DesktopRelayService,
  ) {}

  async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    // The RFB server speaks first, so the agent's dial-back may carry bytes the
    // INSTANT it opens — while we await token validation below, before the relay
    // wires its listener. Capture them synchronously here so they are not dropped.
    const early: BufferedFrame[] = [];
    const capture = (data: RawData, isBinary: boolean): void => void early.push({ data, isBinary });
    socket.on('message', capture);

    // Defense-in-depth: reject any browser Origin (also rejected at the upgrade).
    if (request.headers.origin !== undefined) {
      socket.close(CLOSE_FORBIDDEN, 'origin not allowed');
      return;
    }

    const bearer = extractBearer(request.headers.authorization);
    if (!bearer) {
      socket.close(CLOSE_UNAUTHORIZED, 'authorization required');
      return;
    }
    const principal = await this.tokens.validate(bearer);
    if (!principal) {
      socket.close(CLOSE_UNAUTHORIZED, 'invalid token');
      return;
    }
    if (!principal.scopes.includes(AGENT_SCOPE)) {
      socket.close(CLOSE_FORBIDDEN, 'insufficient scope');
      return;
    }

    const url = new URL(request.url ?? '/', 'http://localhost');
    const streamId = url.searchParams.get('streamId');
    if (!streamId) {
      socket.close(CLOSE_BAD_REQUEST, 'streamId required');
      return;
    }

    // Hand off the captured frames; the relay's own listener takes over from here.
    socket.off('message', capture);
    // Bind the dial-back to the operator it authenticated as; the relay rejects a
    // pairing whose browser side is owned by a different operator (strict binding).
    this.relay.registerAgent(streamId, socket, principal.operatorId, early);
  }
}
