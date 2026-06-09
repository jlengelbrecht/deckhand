import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import { id, terminalServerControlSchema } from '@deckhand/contracts';
import { openTerminalStream, type TerminalSocket } from './pty.js';
import { SessionSpawner, type PtySpawnFn } from './session-spawner.js';

/** A fake PTY whose data/exit can be driven and whose write/resize are recorded. */
function fakePty(pid = 7) {
  let dataCb: ((d: string) => void) | undefined;
  let exitCb: ((e: { exitCode: number }) => void) | undefined;
  const writes: string[] = [];
  const resizes: Array<{ cols: number; rows: number }> = [];
  const pty = {
    pid,
    onData: (cb: (d: string) => void) => {
      dataCb = cb;
      return { dispose: vi.fn() };
    },
    onExit: (cb: (e: { exitCode: number }) => void) => {
      exitCb = cb;
      return { dispose: vi.fn() };
    },
    write: (d: string) => void writes.push(d),
    resize: (cols: number, rows: number) => void resizes.push({ cols, rows }),
    kill: vi.fn(),
  } as unknown as IPty;
  return {
    pty,
    writes,
    resizes,
    emitData: (d: string) => dataCb?.(d),
    emitExit: (exitCode = 0) => exitCb?.({ exitCode }),
  };
}

/** A fake dial-back socket whose lifecycle the test drives. */
function fakeSocket() {
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const sent: Array<{ data: string | Buffer; binary: boolean }> = [];
  const closeSpy = vi.fn();
  const socket = {
    on(event: string, cb: (...a: unknown[]) => void) {
      handlers[event] = cb;
    },
    send(data: string | Buffer) {
      sent.push({ data, binary: Buffer.isBuffer(data) });
    },
    close: closeSpy,
  } as unknown as TerminalSocket;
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

function makeSpawner() {
  return new SessionSpawner({
    workspaceRoot: '/work',
    codingAgentCmd: 'claude',
    skipPermissionsFlag: '--dangerously-skip-permissions',
    runtimeDir: '/run',
    hookSocketPath: '/run/hooks.sock',
    hookBridgeCommand: 'node /agent/hook-bridge.js',
    spawn: vi.fn(() => fakePtyHolder.pty) as unknown as PtySpawnFn,
    mkdir: vi.fn(),
    writeSettings: vi.fn(),
    now: () => new Date('2026-06-07T12:00:00.000Z'),
  });
}

// One PTY shared by the spawner factory per test (re-assigned in beforeEach-ish).
let fakePtyHolder = fakePty();

describe('openTerminalStream broker (Story 2.4)', () => {
  const projectId = id.project.generate();

  const setup = () => {
    fakePtyHolder = fakePty();
    const spawner = makeSpawner();
    const sessionId = id.session.generate();
    spawner.spawn({ sessionId, projectId, mode: 'normal' });
    const sock = fakeSocket();
    const deps = {
      terminalWsUrl: 'wss://cp.example/api/v1/agents/terminal',
      token: 'dk_secret',
      createSocket: vi.fn(() => sock.socket),
      randomId: () => 'abc',
    };
    return { spawner, sessionId, sock, deps };
  };

  it('dials the derived ingest URL with the bearer + streamId query', () => {
    const { spawner, sessionId, deps } = setup();
    const out = openTerminalStream(spawner, sessionId, deps);

    expect(out).toEqual({ streamId: 'term_abc' });
    expect(deps.createSocket).toHaveBeenCalledWith(
      'wss://cp.example/api/v1/agents/terminal?streamId=term_abc',
      { headers: { Authorization: 'Bearer dk_secret' } },
    );
  });

  it('throws for a session that is not running (handler maps to isError)', () => {
    const { spawner, deps } = setup();
    expect(() => openTerminalStream(spawner, id.session.generate(), deps)).toThrow(/not running/i);
  });

  it('on open: attaches a sink and sends the typed attached control frame', () => {
    const { spawner, sessionId, sock, deps } = setup();
    fakePtyHolder.emitData('hello '); // buffered before attach
    openTerminalStream(spawner, sessionId, deps);

    sock.open();

    // First the replayed buffer (binary), then the attached control (text).
    const binary = sock.sent.filter((s) => s.binary);
    const text = sock.sent.filter((s) => !s.binary);
    expect(Buffer.concat(binary.map((s) => s.data as Buffer)).toString('utf8')).toBe('hello ');
    const ctrl = terminalServerControlSchema.parse(JSON.parse(String(text[0]!.data)));
    expect(ctrl).toEqual({ type: 'attached', reattached: false });
  });

  it('forwards live PTY output to the socket as binary after open', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();
    sock.sent.length = 0; // ignore the attach handshake

    fakePtyHolder.emitData('live-output');

    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]!.binary).toBe(true);
    expect((sock.sent[0]!.data as Buffer).toString('utf8')).toBe('live-output');
  });

  it('forwards a binary message to the PTY as input', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();

    sock.message(Buffer.from('ls -la\r', 'utf8'), true);

    expect(fakePtyHolder.writes).toEqual(['ls -la\r']);
  });

  it('forwards a resize text control frame to the PTY', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();

    sock.message(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }), false);

    expect(fakePtyHolder.resizes).toEqual([{ cols: 120, rows: 40 }]);
  });

  it('ignores a malformed control frame without throwing', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();

    expect(() => sock.message('not json', false)).not.toThrow();
    expect(() => sock.message(JSON.stringify({ type: 'bogus' }), false)).not.toThrow();
    expect(fakePtyHolder.resizes).toEqual([]);
  });

  it('detaches (does NOT kill the PTY) when the dial-back closes — reattach depends on this', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();
    sock.sent.length = 0;

    sock.closeEvent();
    fakePtyHolder.emitData('after-close');

    // The session is still alive; nothing is sent to the closed sink.
    expect(spawner.has(sessionId)).toBe(true);
    expect(sock.sent).toHaveLength(0);
  });

  it('sends an exit control frame + closes the socket when the PTY exits', () => {
    const { spawner, sessionId, sock, deps } = setup();
    openTerminalStream(spawner, sessionId, deps);
    sock.open();
    sock.sent.length = 0;

    // The PTY exits → the spawner's onExit closes every attached sink → the
    // broker's sink.close() sends the typed exit frame (with the real exit code)
    // and closes the dial-back.
    fakePtyHolder.emitExit(3);

    const text = sock.sent.filter((s) => !s.binary);
    const exitFrame = terminalServerControlSchema.parse(JSON.parse(String(text.at(-1)!.data)));
    expect(exitFrame).toEqual({ type: 'exit', exitCode: 3 });
    expect(sock.close).toHaveBeenCalled();
    expect(spawner.has(sessionId)).toBe(false);
  });
});
