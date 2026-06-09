import { describe, expect, it, vi } from 'vitest';
import { id } from '@deckhand/contracts';
import {
  type DesktopSocket,
  type DesktopVncSocket,
  openDesktopStream,
} from './desktop.js';

/** A fake dial-back WebSocket whose lifecycle the test drives. */
function fakeSocket() {
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const sent: Buffer[] = [];
  const closeSpy = vi.fn();
  const socket = {
    on(event: string, cb: (...a: unknown[]) => void) {
      handlers[event] = cb;
    },
    send(data: Buffer) {
      sent.push(data);
    },
    close: closeSpy,
  } as unknown as DesktopSocket;
  return {
    socket,
    sent,
    close: closeSpy,
    open: () => handlers.open?.(),
    message: (data: unknown, isBinary: boolean) => handlers.message?.(data, isBinary),
    closeEvent: () => handlers.close?.(),
    errorEvent: () => handlers.error?.(new Error('x')),
  };
}

/** A fake local VNC TCP socket whose lifecycle the test drives. */
function fakeVnc() {
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const writes: Buffer[] = [];
  const destroySpy = vi.fn();
  const socket = {
    on(event: string, cb: (...a: unknown[]) => void) {
      handlers[event] = cb;
    },
    write(data: Buffer) {
      writes.push(data);
    },
    destroy: destroySpy,
  } as unknown as DesktopVncSocket;
  return {
    socket,
    writes,
    destroy: destroySpy,
    connect: () => handlers.connect?.(),
    data: (chunk: Buffer) => handlers.data?.(chunk),
    closeEvent: () => handlers.close?.(),
    errorEvent: () => handlers.error?.(new Error('econnrefused')),
  };
}

describe('openDesktopStream broker (Story 2.6)', () => {
  const sessionId = id.session.generate();

  const setup = () => {
    const sock = fakeSocket();
    const vnc = fakeVnc();
    const deps = {
      desktopWsUrl: 'wss://cp.example/api/v1/agents/remote-desktop',
      token: 'dk_secret',
      vncTarget: '127.0.0.1:5900',
      createSocket: vi.fn(() => sock.socket),
      createVncSocket: vi.fn(() => vnc.socket),
      randomId: () => 'abc',
    };
    return { sock, vnc, deps };
  };

  it('dials the desktop-ingest URL with the bearer + streamId query', () => {
    const { deps } = setup();
    const out = openDesktopStream(sessionId, deps);

    expect(out).toEqual({ streamId: 'rdesk_abc' });
    expect(deps.createSocket).toHaveBeenCalledWith(
      'wss://cp.example/api/v1/agents/remote-desktop?streamId=rdesk_abc',
      { headers: { Authorization: 'Bearer dk_secret' } },
    );
  });

  it('does NOT open the VNC connection until the dial-back is open', () => {
    const { deps } = setup();
    openDesktopStream(sessionId, deps);
    // The dial-back has not opened yet — no TCP connection to the VNC server.
    expect(deps.createVncSocket).not.toHaveBeenCalled();
  });

  it('opens the VNC connection to the configured target once the dial-back opens', () => {
    const { sock, deps } = setup();
    openDesktopStream(sessionId, deps);

    sock.open();

    expect(deps.createVncSocket).toHaveBeenCalledWith('127.0.0.1:5900');
  });

  it('forwards VNC server bytes to the dial-back as binary (RFB passthrough)', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    vnc.data(Buffer.from('RFB 003.008\n', 'utf8'));

    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]!.toString('utf8')).toBe('RFB 003.008\n');
  });

  it('forwards browser bytes to the VNC server (RFB client → server)', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    sock.message(Buffer.from('RFB 003.008\n', 'utf8'), true);

    expect(vnc.writes).toHaveLength(1);
    expect(vnc.writes[0]!.toString('utf8')).toBe('RFB 003.008\n');
  });

  it('fails closed: a VNC connection error closes the dial-back (browser sees unavailable)', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    vnc.errorEvent(); // e.g. ECONNREFUSED — no VNC server listening

    expect(sock.close).toHaveBeenCalled();
  });

  it('tears down the VNC connection when the VNC server closes', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    vnc.closeEvent();

    expect(sock.close).toHaveBeenCalled();
  });

  it('destroys the VNC connection when the dial-back closes', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    sock.closeEvent();

    expect(vnc.destroy).toHaveBeenCalled();
  });

  it('destroys the VNC connection when the dial-back errors', () => {
    const { sock, vnc } = setup();
    openDesktopStream(sessionId, setupDeps(sock, vnc));
    sock.open();

    sock.errorEvent();

    expect(vnc.destroy).toHaveBeenCalled();
  });

  it('fails closed (no throw) when the VNC connect throws synchronously, e.g. a malformed target', () => {
    const sock = fakeSocket();
    const deps = {
      desktopWsUrl: 'wss://cp.example/api/v1/agents/remote-desktop',
      token: 'dk_secret',
      vncTarget: '127.0.0.1:notaport',
      createSocket: () => sock.socket,
      // A bad `host:port` makes `net.connect` throw ERR_SOCKET_BAD_PORT synchronously.
      createVncSocket: () => {
        throw new RangeError('ERR_SOCKET_BAD_PORT');
      },
      randomId: () => 'abc',
    };

    // The synchronous throw inside the dial-back `open` handler must NOT escape.
    expect(() => {
      openDesktopStream(sessionId, deps);
      sock.open();
    }).not.toThrow();
    expect(sock.close).toHaveBeenCalled(); // dial-back closed → browser sees unavailable
  });

  it('fails closed when the VNC server accepts TCP but never speaks RFB (handshake timeout)', () => {
    vi.useFakeTimers();
    try {
      const { sock, vnc } = setup();
      openDesktopStream(sessionId, {
        ...setupDeps(sock, vnc),
        vncHandshakeTimeoutMs: 5_000,
      });
      sock.open(); // VNC TCP "connects" but sends no bytes

      vi.advanceTimersByTime(5_000);

      expect(vnc.destroy).toHaveBeenCalled();
      expect(sock.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the handshake timeout once the first VNC byte arrives (no false reap)', () => {
    vi.useFakeTimers();
    try {
      const { sock, vnc } = setup();
      openDesktopStream(sessionId, {
        ...setupDeps(sock, vnc),
        vncHandshakeTimeoutMs: 5_000,
      });
      sock.open();

      vnc.data(Buffer.from('RFB 003.008\n', 'utf8')); // handshake byte arrives in time
      vi.advanceTimersByTime(10_000);

      expect(vnc.destroy).not.toHaveBeenCalled();
      expect(sock.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // Shared deps builder so the socket + vnc fakes are the ones the broker drives.
  function setupDeps(sock: ReturnType<typeof fakeSocket>, vnc: ReturnType<typeof fakeVnc>) {
    return {
      desktopWsUrl: 'wss://cp.example/api/v1/agents/remote-desktop',
      token: 'dk_secret',
      vncTarget: '127.0.0.1:5900',
      createSocket: () => sock.socket,
      createVncSocket: () => vnc.socket,
      randomId: () => 'abc',
    };
  }
});
