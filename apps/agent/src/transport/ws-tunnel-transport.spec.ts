import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { WsTunnelTransport } from './ws-tunnel-transport.js';

/** Minimal stand-in for a Node `ws` socket: an EventEmitter + send/close spies.
 * `readyState` defaults to OPEN (1) so `send` works; tests flip it to exercise
 * the closed-socket guard. */
class FakeSocket extends EventEmitter {
  sent: string[] = [];
  closed = false;
  readyState = 1; // ws.WebSocket.OPEN
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3; // CLOSED
    this.emit('close');
  }
}

function makeTransport(): { transport: WsTunnelTransport; socket: FakeSocket } {
  const socket = new FakeSocket();
  const transport = new WsTunnelTransport(socket as unknown as WebSocket);
  return { transport, socket };
}

const PING = { jsonrpc: '2.0' as const, id: 1, method: 'ping' };

describe('WsTunnelTransport (Story 2.1)', () => {
  it('parses an inbound JSON-RPC frame and hands it to onmessage', async () => {
    const { transport, socket } = makeTransport();
    const received: unknown[] = [];
    transport.onmessage = (m) => received.push(m);
    await transport.start();

    socket.emit('message', Buffer.from(JSON.stringify(PING)));

    expect(received).toEqual([PING]);
  });

  it('accepts a string payload as well as a Buffer', async () => {
    const { transport, socket } = makeTransport();
    const received: unknown[] = [];
    transport.onmessage = (m) => received.push(m);
    await transport.start();

    socket.emit('message', JSON.stringify(PING));

    expect(received).toEqual([PING]);
  });

  it('routes malformed JSON to onerror without throwing (framing is fail-soft)', async () => {
    const { transport, socket } = makeTransport();
    const onerror = vi.fn();
    transport.onerror = onerror;
    await transport.start();

    expect(() => socket.emit('message', Buffer.from('{not json'))).not.toThrow();
    expect(onerror).toHaveBeenCalledOnce();
    expect(onerror.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it('routes a structurally-invalid JSON-RPC message to onerror', async () => {
    const { transport, socket } = makeTransport();
    const onerror = vi.fn();
    transport.onerror = onerror;
    await transport.start();

    // Valid JSON, but not a JSON-RPC message → schema parse fails.
    socket.emit('message', Buffer.from(JSON.stringify({ hello: 'world' })));

    expect(onerror).toHaveBeenCalledOnce();
  });

  it('serializes outbound messages as JSON text', async () => {
    const { transport, socket } = makeTransport();
    await transport.send(PING);
    expect(socket.sent).toEqual([JSON.stringify(PING)]);
  });

  it('rejects a send on a non-open socket instead of throwing synchronously', async () => {
    const { transport, socket } = makeTransport();
    socket.readyState = 3; // CLOSED (e.g. peer replied after we began closing)
    await expect(transport.send(PING)).rejects.toThrow(/non-open/);
    expect(socket.sent).toEqual([]);
  });

  it('closes the socket and fires onclose', async () => {
    const { transport, socket } = makeTransport();
    const onclose = vi.fn();
    transport.onclose = onclose;
    await transport.start();

    await transport.close();

    expect(socket.closed).toBe(true);
    expect(onclose).toHaveBeenCalledOnce();
  });
});
