import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopSocket, type DesktopSocketLike } from './desktop-socket.js';

/** A fake WS the test drives: trigger open/close/error via addEventListener. */
function fakeSocket() {
  const handlers: Record<string, Array<(e: { code?: number }) => void>> = {};
  const socket = {
    binaryType: 'blob',
    close: vi.fn(),
    addEventListener: (type: string, cb: (e: { code?: number }) => void) => {
      (handlers[type] ??= []).push(cb);
    },
  };
  return {
    socket: socket as unknown as DesktopSocketLike,
    raw: socket,
    open: () => handlers.open?.forEach((cb) => cb({})),
    close: (code?: number) =>
      handlers.close?.forEach((cb) => cb(code === undefined ? {} : { code })),
  };
}

describe('DesktopSocket (Story 2.6)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens the same-origin ?sessionId= URL, sets arraybuffer binaryType, hands over the socket', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const onSocket = vi.fn();
    const ds = new DesktopSocket(
      {
        sessionId: 'ses_1',
        url: (id) => `ws://h/api/v1/remote-desktop?sessionId=${id}`,
        createSocket,
      },
      { onSocket },
    );
    ds.open();
    expect(createSocket).toHaveBeenCalledWith('ws://h/api/v1/remote-desktop?sessionId=ses_1');
    expect(fake.raw.binaryType).toBe('arraybuffer');
    expect(onSocket).toHaveBeenCalledWith(fake.socket);
  });

  it('flips status to connected on socket open', () => {
    const fake = fakeSocket();
    const onStatus = vi.fn();
    const ds = new DesktopSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket: () => fake.socket },
      { onStatus },
    );
    ds.open();
    fake.open();
    expect(onStatus).toHaveBeenCalledWith('connected');
    expect(ds.getStatus()).toBe('connected');
  });

  it('reconnects with backoff on a transient close, handing over a fresh socket (AC5)', () => {
    const sockets = [fakeSocket(), fakeSocket()];
    let i = 0;
    const createSocket = vi.fn(() => sockets[i++]!.socket);
    const onSocket = vi.fn();
    const ds = new DesktopSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket },
      { onSocket },
    );
    ds.open();
    expect(onSocket).toHaveBeenCalledTimes(1);

    sockets[0]!.close(1006); // transient drop
    vi.advanceTimersByTime(500);

    expect(createSocket).toHaveBeenCalledTimes(2);
    expect(onSocket).toHaveBeenCalledTimes(2); // a fresh socket → fresh RFB handshake
  });

  it('stops reconnecting and reports failed on a fatal close code (4404)', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const onStatus = vi.fn();
    const ds = new DesktopSocket(
      { sessionId: 'ses_1', url: () => 'ws://h', createSocket },
      { onStatus },
    );
    ds.open();
    fake.close(4404); // no such session/host — retrying can't fix it

    expect(onStatus).toHaveBeenCalledWith('failed');
    expect(ds.getStatus()).toBe('failed');
    vi.advanceTimersByTime(10_000);
    expect(createSocket).toHaveBeenCalledTimes(1); // never reconnects
  });

  it('does not reconnect after close() (permanent teardown)', () => {
    const fake = fakeSocket();
    const createSocket = vi.fn(() => fake.socket);
    const ds = new DesktopSocket({ sessionId: 'ses_1', url: () => 'ws://h', createSocket }, {});
    ds.open();
    ds.close();
    expect(fake.raw.close).toHaveBeenCalled();
    fake.close(); // a late close must not schedule a reconnect
    vi.advanceTimersByTime(10_000);
    expect(createSocket).toHaveBeenCalledTimes(1);
  });
});
