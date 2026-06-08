import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import {
  TerminalRelayService,
  WS_CLOSE_CONFLICT,
  WS_CLOSE_FORBIDDEN,
} from './terminal-relay.service.js';

/** A fake `ws` socket whose events the test drives; records sends + close + ping. */
function fakeWs() {
  const handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
  const sent: Array<{ data: unknown; binary: boolean }> = [];
  const ws = {
    readyState: 1, // OPEN
    on(event: string, cb: (...a: unknown[]) => void) {
      (handlers[event] ??= []).push(cb);
      return ws;
    },
    send(data: unknown, opts?: { binary?: boolean }) {
      sent.push({ data, binary: Boolean(opts?.binary) });
    },
    ping: vi.fn(),
    close: vi.fn(),
  } as unknown as WebSocket & { ping: ReturnType<typeof vi.fn> };
  return {
    ws,
    sent,
    ping: ws.ping,
    emit: (event: string, ...args: unknown[]) => handlers[event]?.forEach((cb) => cb(...args)),
  };
}

const OP = 'op_1';

describe('TerminalRelayService (Story 2.4)', () => {
  it('flushes the agent early frames (scrollback replay sent during gateway auth) on pair', () => {
    // The agent replays its buffer the instant its dial-back opens — BEFORE the
    // gateway finishes async auth + wires the relay listener — so the gateway
    // captures those frames and hands them to registerAgent. They must reach the
    // browser in order once paired (the regression that an e2e caught: a dropped
    // banner left the terminal blank).
    const relay = new TerminalRelayService();
    const browser = fakeWs();
    const agent = fakeWs();
    const banner = Buffer.from('deckhand-fake-agent ready\r\n');

    relay.registerAgent('s0', agent.ws, OP, [{ data: banner, isBinary: true }]);
    relay.registerBrowser('s0', browser.ws, OP);

    expect(browser.sent).toEqual([{ data: banner, binary: true }]);
  });

  it('pumps frames both ways once browser + agent are paired (binary stays binary)', () => {
    const relay = new TerminalRelayService();
    const browser = fakeWs();
    const agent = fakeWs();

    relay.registerBrowser('s1', browser.ws, OP);
    relay.registerAgent('s1', agent.ws, OP);

    // PTY output: agent → browser (binary)
    agent.emit('message', Buffer.from('pty-out'), true);
    expect(browser.sent).toEqual([{ data: Buffer.from('pty-out'), binary: true }]);

    // Input: browser → agent (binary); resize control: browser → agent (text)
    browser.emit('message', Buffer.from('keys'), true);
    browser.emit('message', '{"type":"resize","cols":80,"rows":24}', false);
    expect(agent.sent).toEqual([
      { data: Buffer.from('keys'), binary: true },
      { data: '{"type":"resize","cols":80,"rows":24}', binary: false },
    ]);
  });

  it('pairs regardless of arrival order (agent first, then browser)', () => {
    const relay = new TerminalRelayService();
    const agent = fakeWs();
    const browser = fakeWs();

    relay.registerAgent('s2', agent.ws, OP);
    relay.registerBrowser('s2', browser.ws, OP);

    agent.emit('message', Buffer.from('x'), true);
    expect(browser.sent).toHaveLength(1);
  });

  it('buffers pre-pairing frames and flushes them on pair (scrollback replay not lost)', () => {
    const relay = new TerminalRelayService();
    const agent = fakeWs();
    const browser = fakeWs();

    // The agent dials back and floods its scrollback replay BEFORE the browser
    // registers — these must not be dropped (P1).
    relay.registerAgent('s6', agent.ws, OP);
    agent.emit('message', Buffer.from('scrollback'), true);
    agent.emit('message', JSON.stringify({ type: 'attached', reattached: true }), false);
    expect(browser.sent).toHaveLength(0); // nothing forwarded yet — buffered

    relay.registerBrowser('s6', browser.ws, OP);
    expect(browser.sent).toEqual([
      { data: Buffer.from('scrollback'), binary: true },
      { data: JSON.stringify({ type: 'attached', reattached: true }), binary: false },
    ]);
  });

  it('tears down both sides and forgets the stream when one side closes', () => {
    const relay = new TerminalRelayService();
    const browser = fakeWs();
    const agent = fakeWs();
    relay.registerBrowser('s3', browser.ws, OP);
    relay.registerAgent('s3', agent.ws, OP);
    expect(relay.has('s3')).toBe(true);

    browser.emit('close');

    expect(agent.ws.close).toHaveBeenCalled();
    expect(relay.has('s3')).toBe(false);
  });

  it('cleans up a pending stream when its only side closes before pairing (P2)', () => {
    const relay = new TerminalRelayService();
    const browser = fakeWs();
    relay.registerBrowser('s7', browser.ws, OP);
    expect(relay.has('s7')).toBe(true);

    browser.emit('close'); // operator gives up before the agent dials back

    expect(relay.has('s7')).toBe(false);
  });

  it('rejects a dial-back whose operator does not own the stream (D1, 4403)', () => {
    const relay = new TerminalRelayService();
    const browser = fakeWs();
    const agent = fakeWs();

    relay.registerBrowser('s8', browser.ws, 'op_owner');
    relay.registerAgent('s8', agent.ws, 'op_attacker');

    expect(agent.ws.close).toHaveBeenCalledWith(WS_CLOSE_FORBIDDEN, expect.any(String));
    expect(browser.ws.close).toHaveBeenCalledWith(WS_CLOSE_FORBIDDEN, expect.any(String));
    expect(relay.has('s8')).toBe(false);
  });

  it('rejects a second browser for the same stream (keeps the live one)', () => {
    const relay = new TerminalRelayService();
    const first = fakeWs();
    const second = fakeWs();
    relay.registerBrowser('s4', first.ws, OP);
    relay.registerBrowser('s4', second.ws, OP);

    expect(second.ws.close).toHaveBeenCalledWith(WS_CLOSE_CONFLICT, expect.any(String));
    expect(first.ws.close).not.toHaveBeenCalled();
  });

  it('closes an unpaired side after the pairing timeout', () => {
    vi.useFakeTimers();
    try {
      const relay = new TerminalRelayService(1000);
      const browser = fakeWs();
      relay.registerBrowser('s5', browser.ws, OP);
      expect(relay.has('s5')).toBe(true);

      vi.advanceTimersByTime(1000);

      expect(browser.ws.close).toHaveBeenCalled();
      expect(relay.has('s5')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reaps a half-open paired stream that misses a heartbeat (P3)', () => {
    vi.useFakeTimers();
    try {
      const relay = new TerminalRelayService(10_000, 500);
      const browser = fakeWs();
      const agent = fakeWs();
      relay.registerBrowser('s9', browser.ws, OP);
      relay.registerAgent('s9', agent.ws, OP);

      vi.advanceTimersByTime(500); // tick 1: ping both, mark not-alive
      expect(browser.ping).toHaveBeenCalled();
      expect(agent.ping).toHaveBeenCalled();
      expect(relay.has('s9')).toBe(true);

      vi.advanceTimersByTime(500); // tick 2: no pong came back → reap
      expect(relay.has('s9')).toBe(false);
      expect(browser.ws.close).toHaveBeenCalled();
      expect(agent.ws.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a ponging stream survives the heartbeat (P3)', () => {
    vi.useFakeTimers();
    try {
      const relay = new TerminalRelayService(10_000, 500);
      const browser = fakeWs();
      const agent = fakeWs();
      relay.registerBrowser('s10', browser.ws, OP);
      relay.registerAgent('s10', agent.ws, OP);

      vi.advanceTimersByTime(500); // tick 1: ping, mark not-alive
      browser.emit('pong');
      agent.emit('pong'); // both answer → alive again
      vi.advanceTimersByTime(500); // tick 2: still alive → not reaped

      expect(relay.has('s10')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
