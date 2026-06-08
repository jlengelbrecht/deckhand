import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  type JSONRPCMessage,
  JSONRPCMessageSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebSocket } from 'ws';

/**
 * Custom MCP transport over an already-open Node `ws` socket (AR-7, AC2/AC5).
 *
 * We do NOT use the SDK's `WebSocketClientTransport`: it is client-only, cannot
 * set an `Authorization` header on the upgrade, hardcodes the `'mcp'`
 * subprotocol, has no reconnection, and WebSocket is not in the MCP spec
 * (SEP-1288 is still draft). The `Transport` interface, by contrast, is tiny and
 * the spec blesses custom transports — so we wrap a raw `ws` socket whose bearer
 * token rode in the upgrade headers. The SAME shape is used on both ends: the
 * Agent wraps its outbound socket and runs the MCP `Server`; the Control Plane
 * wraps the accepted socket and runs the MCP `Client`. Framing is line-delimited
 * JSON-RPC validated by `JSONRPCMessageSchema` — a malformed frame surfaces on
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
      // whose optional-call short-circuits and would skip validation (silently
      // dropping malformed frames) whenever no message handler is attached.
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
