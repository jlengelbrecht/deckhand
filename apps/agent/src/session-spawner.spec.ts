import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import { id, mcpSpawnSession } from '@deckhand/contracts';
import {
  SessionSpawner,
  type PtySpawnFn,
  type TerminalSink,
  createRingBuffer,
  tailWithinBytes,
} from './session-spawner.js';

/**
 * A minimal fake `IPty` — an in-memory PTY that records writes/resizes/kills and
 * lets a test drive `onData`/`onExit` synchronously. Never launches a real
 * process.
 */
function fakePty(pid = 4242) {
  let dataCb: ((d: string) => void) | undefined;
  let exitCb: ((e: { exitCode: number; signal?: number }) => void) | undefined;
  const writes: string[] = [];
  const resizes: Array<{ cols: number; rows: number }> = [];
  const kill = vi.fn();
  const pty = {
    pid,
    onData: (cb: (d: string) => void) => {
      dataCb = cb;
      return { dispose: vi.fn() };
    },
    onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => {
      exitCb = cb;
      return { dispose: vi.fn() };
    },
    write: (d: string) => void writes.push(d),
    resize: (cols: number, rows: number) => void resizes.push({ cols, rows }),
    kill,
  } as unknown as IPty;
  return {
    pty,
    kill,
    writes,
    resizes,
    emitData: (d: string) => dataCb?.(d),
    emitExit: (exitCode = 0) => exitCb?.({ exitCode }),
  };
}

/** A fake terminal sink capturing what the spawner pushes to an attached viewer. */
function fakeSink(): TerminalSink & {
  written: string[];
  closed: boolean;
  closedWith: number | null | undefined;
} {
  const written: string[] = [];
  const sink = {
    written,
    closed: false,
    closedWith: undefined as number | null | undefined,
    write(d: string) {
      written.push(d);
    },
    close(exitCode: number | null) {
      sink.closed = true;
      sink.closedWith = exitCode;
    },
  };
  return sink;
}

function makeSpawner(spawn: PtySpawnFn, overrides: Record<string, unknown> = {}) {
  return new SessionSpawner({
    workspaceRoot: '/work',
    codingAgentCmd: 'claude',
    skipPermissionsFlag: '--dangerously-skip-permissions',
    spawn,
    mkdir: vi.fn(),
    now: () => new Date('2026-06-07T12:00:00.000Z'),
    ...overrides,
  });
}

describe('SessionSpawner (Story 2.2 + node-pty in 2.4)', () => {
  const sessionId = id.session.generate();
  const projectId = id.project.generate();

  it('spawns a NORMAL session under a PTY (no skip flag) in the project workdir', () => {
    const spawn = vi.fn(() => fakePty(4242).pty);
    const spawner = makeSpawner(spawn as unknown as PtySpawnFn);

    const result = spawner.spawn({ sessionId, projectId, mode: 'normal' });

    expect(spawn).toHaveBeenCalledWith('claude', [], {
      cwd: '/work/' + projectId,
      cols: 80,
      rows: 24,
    });
    expect(() => mcpSpawnSession.result.parse(result)).not.toThrow();
    expect(result).toEqual({ pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' });
    expect(spawner.has(sessionId)).toBe(true);
  });

  it('passes the skip-permissions flag for an UNATTENDED session (FR-5)', () => {
    const spawn = vi.fn(() => fakePty(99).pty);
    const spawner = makeSpawner(spawn as unknown as PtySpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'unattended' });

    expect(spawn).toHaveBeenCalledWith('claude', ['--dangerously-skip-permissions'], {
      cwd: '/work/' + projectId,
      cols: 80,
      rows: 24,
    });
  });

  it('creates the project working directory before spawning', () => {
    const mkdir = vi.fn();
    const spawner = makeSpawner(vi.fn(() => fakePty(7).pty) as unknown as PtySpawnFn, { mkdir });

    spawner.spawn({ sessionId, projectId, mode: 'normal' });

    expect(mkdir).toHaveBeenCalledWith('/work/' + projectId);
  });

  it('maps a synchronous PTY-spawn failure to a failed-start error', () => {
    const spawn = vi.fn(() => {
      throw new Error('boom');
    });
    const spawner = makeSpawner(spawn as unknown as PtySpawnFn);

    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow(/failed to spawn/i);
    expect(spawner.has(sessionId)).toBe(false);
  });

  it('rejects a duplicate sessionId (the CP should never reissue)', () => {
    const spawner = makeSpawner(vi.fn(() => fakePty(1).pty) as unknown as PtySpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'normal' });
    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow(/already/i);
  });

  it('rejects malformed args at the boundary (non-ses_ id)', () => {
    const spawner = makeSpawner(vi.fn(() => fakePty(1).pty) as unknown as PtySpawnFn);
    expect(() =>
      spawner.spawn({ sessionId: id.host.generate(), projectId, mode: 'normal' } as never),
    ).toThrow();
  });

  it('stops tracking a session once its PTY exits', () => {
    const fake = fakePty(5);
    const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'normal' });
    expect(spawner.has(sessionId)).toBe(true);
    fake.emitExit(0);
    expect(spawner.has(sessionId)).toBe(false);
  });

  describe('attach + scrollback buffer (Story 2.4 — AC2)', () => {
    it('replays the buffered output to a new sink, then streams live data', () => {
      const fake = fakePty();
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      fake.emitData('before-attach ');
      const sink = fakeSink();
      const { reattached } = spawner.attach(sessionId, sink);

      expect(reattached).toBe(false); // first attach
      expect(sink.written.join('')).toBe('before-attach '); // buffer replayed first
      fake.emitData('after-attach');
      expect(sink.written.join('')).toBe('before-attach after-attach'); // then live
    });

    it('reports reattached=true on a second attach (drives "reattached, live")', () => {
      const fake = fakePty();
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      const first = spawner.attach(sessionId, fakeSink());
      first.detach();
      const second = spawner.attach(sessionId, fakeSink());

      expect(first.reattached).toBe(false);
      expect(second.reattached).toBe(true);
    });

    it('stops streaming to a detached sink', () => {
      const fake = fakePty();
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      const sink = fakeSink();
      const { detach } = spawner.attach(sessionId, sink);
      detach();
      fake.emitData('should-not-arrive');

      expect(sink.written.join('')).toBe('');
    });

    it('throws when attaching to a session that is not running', () => {
      const spawner = makeSpawner(vi.fn(() => fakePty().pty) as unknown as PtySpawnFn);
      expect(() => spawner.attach(sessionId, fakeSink())).toThrow(/not running/i);
    });
  });

  describe('write + resize (Story 2.4 — AC1/AC3)', () => {
    it('forwards operator input to the PTY', () => {
      const fake = fakePty();
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      spawner.write(sessionId, 'ls -la\r');
      expect(fake.writes).toEqual(['ls -la\r']);
    });

    it('resizes the PTY to the operator geometry', () => {
      const fake = fakePty();
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      spawner.resize(sessionId, 120, 40);
      expect(fake.resizes).toEqual([{ cols: 120, rows: 40 }]);
    });

    it('throws on write/resize to an unknown session', () => {
      const spawner = makeSpawner(vi.fn(() => fakePty().pty) as unknown as PtySpawnFn);
      expect(() => spawner.write(sessionId, 'x')).toThrow(/not running/i);
      expect(() => spawner.resize(sessionId, 80, 24)).toThrow(/not running/i);
    });
  });

  describe('terminate (Story 2.3)', () => {
    it('signals the tracked PTY with SIGTERM and reports an exitedAt (AC4)', () => {
      const fake = fakePty(5);
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      const result = spawner.terminate(sessionId);

      expect(fake.kill).toHaveBeenCalledTimes(1);
      expect(fake.kill.mock.calls[0]?.[0]).toBe('SIGTERM');
      expect(result).toEqual({ exitedAt: '2026-06-07T12:00:00.000Z', exitCode: null });
    });

    it('closes attached sinks when the PTY exits', () => {
      const fake = fakePty(5);
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });
      const sink = fakeSink();
      spawner.attach(sessionId, sink);

      fake.emitExit(0);

      expect(sink.closed).toBe(true);
      expect(spawner.has(sessionId)).toBe(false);
    });

    it('threads the real PTY exit code to attached sinks (Story 2.4 review)', () => {
      const fake = fakePty(5);
      const spawner = makeSpawner(vi.fn(() => fake.pty) as unknown as PtySpawnFn);
      spawner.spawn({ sessionId, projectId, mode: 'normal' });
      const sink = fakeSink();
      spawner.attach(sessionId, sink);

      fake.emitExit(37);

      expect(sink.closedWith).toBe(37);
    });

    it('throws when the session id is not tracked', () => {
      const spawner = makeSpawner(vi.fn(() => fakePty(5).pty) as unknown as PtySpawnFn);
      expect(() => spawner.terminate(sessionId)).toThrow(/not running/i);
    });
  });

  describe('liveSessionIds (Story 2.3 reconcile probe)', () => {
    it('reflects the tracked sessions and drops one on exit', () => {
      const fakeA = fakePty(1);
      const fakeB = fakePty(2);
      const a = id.session.generate();
      const b = id.session.generate();
      const spawn = vi
        .fn()
        .mockImplementationOnce(() => fakeA.pty)
        .mockImplementationOnce(() => fakeB.pty);
      const spawner = makeSpawner(spawn as unknown as PtySpawnFn);

      spawner.spawn({ sessionId: a, projectId, mode: 'normal' });
      spawner.spawn({ sessionId: b, projectId, mode: 'normal' });
      expect(spawner.liveSessionIds().sort()).toEqual([a, b].sort());

      fakeA.emitExit(0);
      expect(spawner.liveSessionIds()).toEqual([b]);
    });
  });

  describe('ring buffer (Story 2.4 review — byte-accurate + boundary-safe)', () => {
    it('evicts oldest chunks by UTF-8 byte size (multibyte counts as >1)', () => {
      const buf = createRingBuffer(10); // 10 bytes
      buf.append('世界'); // 6 UTF-8 bytes (3 each)
      buf.append('xy'); // +2 = 8 bytes, fits
      expect(buf.snapshot()).toBe('世界xy');
      buf.append('zzz'); // +3 = 11 > 10 → evict the oldest whole chunk ('世界')
      expect(buf.snapshot()).toBe('xyzzz');
    });

    it('trims an oversized single chunk to a UTF-8 char boundary (no mid-codepoint)', () => {
      const buf = createRingBuffer(6); // 6 bytes
      buf.append('a世界'); // 1 + 3 + 3 = 7 bytes > 6
      const snap = buf.snapshot();
      // The tail must start on a char boundary — never a lone continuation byte.
      expect(Buffer.byteLength(snap, 'utf8')).toBeLessThanOrEqual(6);
      expect(snap).toBe('世界'); // last 6 bytes land on a clean boundary; the 'a' prefix is dropped
      expect(snap.includes('�')).toBe(false);
    });

    it('tailWithinBytes never splits a surrogate pair / multibyte glyph', () => {
      expect(tailWithinBytes('hello', 100)).toBe('hello'); // under cap, untouched
      expect(tailWithinBytes('😀😀', 5)).toBe('😀'); // each emoji is 4 bytes; keep one whole
      expect(tailWithinBytes('😀😀', 5).includes('�')).toBe(false);
    });
  });
});
