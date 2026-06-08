import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalSocket, type TerminalSocketLike } from './terminal-socket.js';

/** A fake WS the test drives: capture sends, trigger open/message/close. */
function fakeSocket() {
  const sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  const socket = {
    binaryType: 'blob',
    send: (d: string | ArrayBufferLike | ArrayBufferView) => void sent.push(d),
    close: vi.fn(),
    onopen: null as (() => void) | null,
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onclose: null as ((e?: { code?: number }) => void) | null,
    onerror: null as (() => void) | null,
  };
  return {
    socket: socket as unknown as TerminalSocketLike,
    sent,
    message: (data: unknown) => socket.onmessage?.({ data }),
    close: (code?: number) => socket.onclose?.(code === undefined ? undefined : { code }),
    raw: socket,
  };
}

describe('TerminalSocket (Story 2.4)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens the same-origin ?sessionId= URL and sets arraybuffer binaryType', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: (id) => `ws://h/api/v1/terminal?sessionId=${id}`, createSocket },
      {},
    );
    ts.open();
    expect(createSocket).toHaveBeenCalledWith('ws://h/api/v1/terminal?sessionId=ses_1');
    expect(fake.raw.binaryType).toBe('arraybuffer');
  });

  it('delivers a binary frame to onData as bytes', () => {
    const fake = fakeSocket();
    const onData = vi.fn();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket: () => fake.socket },
      { onData },
    );
    ts.open();
    fake.message(new TextEncoder().encode('pty-out').buffer);
    expect(onData).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(onData.mock.calls[0]![0])).toBe('pty-out');
  });

  it('parses an attached control frame, flips status to connected, and forwards it', () => {
    const fake = fakeSocket();
    const onControl = vi.fn();
    const onStatus = vi.fn();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket: () => fake.socket },
      { onControl, onStatus },
    );
    ts.open();
    fake.message(JSON.stringify({ type: 'attached', reattached: true }));
    expect(onControl).toHaveBeenCalledWith({ type: 'attached', reattached: true });
    expect(onStatus).toHaveBeenCalledWith('connected');
    expect(ts.getStatus()).toBe('connected');
  });

  it('sends operator input as a binary frame', () => {
    const fake = fakeSocket();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket: () => fake.socket },
      {},
    );
    ts.open();
    ts.send('ls\r');
    expect(fake.sent).toHaveLength(1);
    const frame = fake.sent[0];
    expect(ArrayBuffer.isView(frame)).toBe(true);
    expect(new TextDecoder().decode(frame as Uint8Array)).toBe('ls\r');
  });

  it('sends a resize as a typed text control frame', () => {
    const fake = fakeSocket();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket: () => fake.socket },
      {},
    );
    ts.open();
    ts.resize(120, 40);
    expect(fake.sent[0]).toBe(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
  });

  it('reconnects with backoff on close (re-opening the same URL)', () => {
    let opens = 0;
    const sockets = [fakeSocket(), fakeSocket()];
    const createSocket = vi.fn(() => sockets[opens++]!.socket);
    const onStatus = vi.fn();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket },
      { onStatus },
    );
    ts.open();
    expect(createSocket).toHaveBeenCalledTimes(1);

    sockets[0]!.close();
    expect(onStatus).toHaveBeenCalledWith('reconnecting');
    vi.advanceTimersByTime(500);
    expect(createSocket).toHaveBeenCalledTimes(2);
  });

  it('stops reconnecting and reports failed on a fatal close code (4404)', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const onStatus = vi.fn();
    const ts = new TerminalSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket },
      { onStatus },
    );
    ts.open();
    fake.close(4404); // no such session — retrying can't fix it

    expect(onStatus).toHaveBeenCalledWith('failed');
    expect(ts.getStatus()).toBe('failed');
    vi.advanceTimersByTime(10_000);
    expect(createSocket).toHaveBeenCalledTimes(1); // never reconnects
  });

  it('still reconnects on a transient close code (4408 pair timeout)', () => {
    const sockets = [fakeSocket(), fakeSocket()];
    let i = 0;
    const createSocket = vi.fn(() => sockets[i++]!.socket);
    const ts = new TerminalSocket({ sessionId: 'ses_1', url: () => 'ws://h', createSocket }, {});
    ts.open();
    sockets[0]!.close(4408);
    vi.advanceTimersByTime(500);
    expect(createSocket).toHaveBeenCalledTimes(2);
  });

  it('does not reconnect after close() (permanent teardown)', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const ts = new TerminalSocket({ sessionId: 'ses_1', url: () => 'ws://h', createSocket }, {});
    ts.open();
    ts.close();
    expect(fake.raw.close).toHaveBeenCalled();
    fake.close(); // a late onclose must not schedule a reconnect
    vi.advanceTimersByTime(10_000);
    expect(createSocket).toHaveBeenCalledTimes(1);
  });
});
