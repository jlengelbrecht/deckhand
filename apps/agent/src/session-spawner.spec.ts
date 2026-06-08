import { describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { id, mcpSpawnSession } from '@deckhand/contracts';
import { SessionSpawner, type SpawnFn } from './session-spawner.js';

/** A minimal fake child: only `.pid` + `.once` are exercised by the spawner. */
function fakeChild(pid: number | undefined): ChildProcess {
  return { pid, once: vi.fn() } as unknown as ChildProcess;
}

function makeSpawner(spawn: SpawnFn, overrides: Record<string, unknown> = {}) {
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

describe('SessionSpawner (Story 2.2)', () => {
  const sessionId = id.session.generate();
  const projectId = id.project.generate();

  it('spawns a NORMAL session with no skip-permissions flag, in the project workdir', () => {
    const spawn = vi.fn(() => fakeChild(4242));
    const spawner = makeSpawner(spawn as unknown as SpawnFn);

    const result = spawner.spawn({ sessionId, projectId, mode: 'normal' });

    expect(spawn).toHaveBeenCalledWith('claude', [], { cwd: '/work/' + projectId });
    expect(() => mcpSpawnSession.result.parse(result)).not.toThrow();
    expect(result).toEqual({ pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' });
    expect(spawner.has(sessionId)).toBe(true);
  });

  it('passes the skip-permissions flag for an UNATTENDED session (FR-5)', () => {
    const spawn = vi.fn(() => fakeChild(99));
    const spawner = makeSpawner(spawn as unknown as SpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'unattended' });

    expect(spawn).toHaveBeenCalledWith('claude', ['--dangerously-skip-permissions'], {
      cwd: '/work/' + projectId,
    });
  });

  it('creates the project working directory before spawning', () => {
    const mkdir = vi.fn();
    const spawn = vi.fn(() => fakeChild(7));
    const spawner = makeSpawner(spawn as unknown as SpawnFn, { mkdir });

    spawner.spawn({ sessionId, projectId, mode: 'normal' });

    expect(mkdir).toHaveBeenCalledWith('/work/' + projectId);
  });

  it('throws when the coding-agent command did not start (no pid → ENOENT path)', () => {
    const spawn = vi.fn(() => fakeChild(undefined));
    const spawner = makeSpawner(spawn as unknown as SpawnFn);

    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow();
    expect(spawner.has(sessionId)).toBe(false);
  });

  it('attaches the async `error` listener BEFORE the no-pid throw so a deferred ENOENT never crashes the agent', () => {
    // `spawn` returns a pid-less child (missing command). Node emits `error`
    // asynchronously; if no listener is attached before we throw, that event is
    // uncaught and takes down the whole agent. The handlers must be wired first.
    const once = vi.fn();
    const child = { pid: undefined, once } as unknown as ChildProcess;
    const spawner = makeSpawner(vi.fn(() => child) as unknown as SpawnFn);

    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow();
    const events = once.mock.calls.map((c) => c[0]);
    expect(events).toContain('error');
    // The registered handler must tolerate an untracked session (no-op delete).
    const errorHandler = once.mock.calls.find((c) => c[0] === 'error')?.[1];
    expect(() => errorHandler?.(new Error('spawn claude ENOENT'))).not.toThrow();
  });

  it('throws when the spawn fn throws synchronously', () => {
    const spawn = vi.fn(() => {
      throw new Error('boom');
    });
    const spawner = makeSpawner(spawn as unknown as SpawnFn);

    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow(/boom/);
  });

  it('rejects a duplicate sessionId (the CP should never reissue)', () => {
    const spawn = vi.fn(() => fakeChild(1));
    const spawner = makeSpawner(spawn as unknown as SpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'normal' });
    expect(() => spawner.spawn({ sessionId, projectId, mode: 'normal' })).toThrow(/already/i);
  });

  it('rejects malformed args at the boundary (non-ses_ id)', () => {
    const spawner = makeSpawner(vi.fn(() => fakeChild(1)) as unknown as SpawnFn);
    expect(() =>
      spawner.spawn({ sessionId: id.host.generate(), projectId, mode: 'normal' } as never),
    ).toThrow();
  });

  it('stops tracking a session once its process exits', () => {
    // Capture the exit handler the spawner registers, then invoke it.
    let exitHandler: (() => void) | undefined;
    const child = {
      pid: 5,
      once: (event: string, cb: () => void) => {
        if (event === 'exit') exitHandler = cb;
      },
    } as unknown as ChildProcess;
    const spawner = makeSpawner(vi.fn(() => child) as unknown as SpawnFn);

    spawner.spawn({ sessionId, projectId, mode: 'normal' });
    expect(spawner.has(sessionId)).toBe(true);
    exitHandler?.();
    expect(spawner.has(sessionId)).toBe(false);
  });

  describe('terminate (Story 2.3)', () => {
    it('signals the tracked child with SIGTERM and reports an exitedAt (AC4)', () => {
      const kill = vi.fn();
      const spawner = makeSpawner(vi.fn(() => fakeChild(5)) as unknown as SpawnFn, { kill });
      spawner.spawn({ sessionId, projectId, mode: 'normal' });

      const result = spawner.terminate(sessionId);

      expect(kill).toHaveBeenCalledTimes(1);
      expect(kill.mock.calls[0]?.[1]).toBe('SIGTERM');
      expect(result).toEqual({ exitedAt: '2026-06-07T12:00:00.000Z', exitCode: null });
    });

    it('throws when the session id is not tracked', () => {
      const spawner = makeSpawner(vi.fn(() => fakeChild(5)) as unknown as SpawnFn, { kill: vi.fn() });
      expect(() => spawner.terminate(sessionId)).toThrow(/not running/i);
    });
  });

  describe('liveSessionIds (Story 2.3 reconcile probe)', () => {
    it('reflects the tracked sessions and drops one on exit', () => {
      const exitHandlers = new Map<string, () => void>();
      const makeTracked = (pid: number, key: string) =>
        ({
          pid,
          once: (event: string, cb: () => void) => {
            if (event === 'exit') exitHandlers.set(key, cb);
          },
        }) as unknown as ChildProcess;
      const a = id.session.generate();
      const b = id.session.generate();
      const spawn = vi
        .fn()
        .mockImplementationOnce(() => makeTracked(1, a))
        .mockImplementationOnce(() => makeTracked(2, b));
      const spawner = makeSpawner(spawn as unknown as SpawnFn);

      spawner.spawn({ sessionId: a, projectId, mode: 'normal' });
      spawner.spawn({ sessionId: b, projectId, mode: 'normal' });
      expect(spawner.liveSessionIds().sort()).toEqual([a, b].sort());

      exitHandlers.get(a)?.();
      expect(spawner.liveSessionIds()).toEqual([b]);
    });
  });
});
