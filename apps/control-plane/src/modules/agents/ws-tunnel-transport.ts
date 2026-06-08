import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  type JSONRPCMessage,
  JSONRPCMessageSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebSocket } from 'ws';

/**
 * Control-Plane copy of the custom MCP transport (AR-7, AC2/AC5). Identical in
 * shape to the Agent's `apps/agent/src/transport/ws-tunnel-transport.ts`, but
 * duplicated deliberately: the trust edge means the Control Plane MUST NOT import
 * Agent internals — both ends share ONLY `@deckhand/contracts`. Here the wrapped
 * socket is the one the Control Plane ACCEPTED on the inbound upgrade, and the
 * MCP role is `Client` (the Agent serves the tools; we call them). Framing is
 * JSON-RPC validated by `JSONRPCMessageSchema`; a malformed frame surfaces on
 * `onerror`, never as an uncaught throw.
 */
export class WsTunnelTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  sessionId?: string;

  constructor(private readonly socket: WebSocket) {}

  async start(): Promise<void> {
    this.socket.on('message', (data: unknown) => {
      // Parse + validate UNCONDITIONALLY — never inside `onmessage?.(parse(...))`,
      // whose optional-call short-circuits and would skip validation when no
      // handler is attached.
      let message: JSONRPCMessage;
      try {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        message = JSONRPCMessageSchema.parse(JSON.parse(text));
      } catch (error) {
        this.onerror?.(error as Error);
        return;
      }
      this.onmessage?.(message);
    });
    this.socket.on('close', () => this.onclose?.());
    this.socket.on('error', (error: Error) => this.onerror?.(error));
  }

  async send(message: JSONRPCMessage): Promise<void> {
    // Reject cleanly if the peer replies after we began closing — `ws` throws
    // synchronously on a non-OPEN socket, which would otherwise escape as an
    // unhandled rejection from the MCP layer's write path. (ws OPEN === 1.)
    if (this.socket.readyState !== 1) {
      throw new Error('cannot send on a non-open WebSocket');
    }
    this.socket.send(JSON.stringify(message));
  }

  async close(): Promise<void> {
    this.socket.close();
  }
}
