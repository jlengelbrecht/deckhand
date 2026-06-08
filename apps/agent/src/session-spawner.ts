// Coding-Agent session spawner (FR-5, AC1; Story 2.2). The executor side of the
// trust edge: the Control Plane mints the `ses_` id and decides WHETHER to spawn
// (cap / reachability / unattended-needs-envelope gates); this class only DOES the
// spawn when commanded via the typed `spawnSession` MCP tool. It starts the
// configured Coding-Agent command in a per-project working directory and tracks
// the child by session id so later stories can attach (2.4) / terminate (2.3).
//
// v1 SIMPLIFICATION: the process starts in `<workspaceRoot>/<projectId>` with no
// repo clone or git-worktree isolation — real checkout is Epic 4 (FR-19-22) and
// sandbox/worktree-per-session is Epic 5 (FR-28). Those land behind this seam.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mcpSpawnSession, mcpTerminateSession } from '@deckhand/contracts';
import type { z } from 'zod';

export type SpawnSessionArgs = z.infer<typeof mcpSpawnSession.args>;
export type SpawnSessionResult = z.infer<typeof mcpSpawnSession.result>;
export type TerminateSessionResult = z.infer<typeof mcpTerminateSession.result>;

/** Injectable kill seam (defaults to `child.kill`) so tests never signal a real process. */
export type KillFn = (child: ChildProcess, signal: NodeJS.Signals) => void;

/** Documented defaults shared with the env loader (apps/agent/src/config/env.ts). */
export const DEFAULT_CODING_AGENT_CMD = 'claude';
export const DEFAULT_SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions';
/** Where per-project session working directories live when not configured. */
export function defaultWorkspaceRoot(): string {
  return join(homedir(), '.deckhand', 'workspaces');
}

/** Injectable spawn seam (defaults to `node:child_process.spawn`) so tests never launch a real coding agent. */
export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string },
) => ChildProcess;

export interface SessionSpawnerOptions {
  workspaceRoot: string;
  codingAgentCmd: string;
  skipPermissionsFlag: string;
  /** Injectable for tests. */
  spawn?: SpawnFn;
  /** Injectable for tests; defaults to a recursive mkdir. */
  mkdir?: (dir: string) => void;
  /** Injectable clock for tests; defaults to `new Date()`. */
  now?: () => Date;
  /** Injectable for tests; defaults to `child.kill(signal)`. */
  kill?: KillFn;
}

interface TrackedSession {
  child: ChildProcess;
  pid: number;
  startedAt: string;
  projectId: string;
  mode: string;
}

export class SessionSpawner {
  private readonly sessions = new Map<string, TrackedSession>();
  private readonly workspaceRoot: string;
  private readonly codingAgentCmd: string;
  private readonly skipPermissionsFlag: string;
  private readonly spawnFn: SpawnFn;
  private readonly mkdir: (dir: string) => void;
  private readonly now: () => Date;
  private readonly kill: KillFn;

  constructor(opts: SessionSpawnerOptions) {
    this.workspaceRoot = opts.workspaceRoot;
    this.codingAgentCmd = opts.codingAgentCmd;
    this.skipPermissionsFlag = opts.skipPermissionsFlag;
    this.spawnFn = opts.spawn ?? ((cmd, args, options) => nodeSpawn(cmd, args, options));
    this.mkdir = opts.mkdir ?? ((dir) => void mkdirSync(dir, { recursive: true }));
    this.now = opts.now ?? (() => new Date());
    this.kill = opts.kill ?? ((child, signal) => void child.kill(signal));
  }

  /**
   * Start a Coding-Agent process for an already-persisted session id (AC1). Args
   * are validated against the SSOT contract at the boundary. A `normal` session
   * starts the bare command; an `unattended` (skip-permissions) session appends
   * the configured skip flag (FR-5). Returns the OS pid + start time for the
   * Control Plane to record (NFR-6). Throws if the process did not start or the
   * session id is already running.
   */
  spawn(rawArgs: SpawnSessionArgs): SpawnSessionResult {
    const args = mcpSpawnSession.args.parse(rawArgs);
    if (this.sessions.has(args.sessionId)) {
      throw new Error(`session ${args.sessionId} is already running`);
    }

    const cwd = join(this.workspaceRoot, args.projectId);
    this.mkdir(cwd);

    const cmdArgs = args.mode === 'unattended' ? [this.skipPermissionsFlag] : [];
    let child: ChildProcess;
    try {
      child = this.spawnFn(this.codingAgentCmd, cmdArgs, { cwd });
    } catch (err) {
      throw new Error(`failed to spawn coding agent: ${(err as Error).message}`);
    }

    // Attach lifecycle listeners FIRST — before the no-pid check that can throw.
    // `child_process.spawn` does NOT throw on a missing command: it returns a
    // child with `pid === undefined` and emits `error` (ENOENT) ASYNCHRONOUSLY.
    // If we throw on the missing pid before attaching an `error` listener, that
    // deferred event has no handler and Node rethrows it as an uncaught
    // exception — crashing the whole Agent. Keeping the map honest (drop the
    // session on exit/error) doubles as the listener that swallows that event;
    // `delete` is a harmless no-op when the session was never tracked.
    child.once('exit', () => this.sessions.delete(args.sessionId));
    child.once('error', () => this.sessions.delete(args.sessionId));

    // A missing pid means the command never started — surface it as a failed
    // start so the Control Plane can mark the row failed.
    const pid = child.pid;
    if (pid === undefined) {
      throw new Error(`coding agent "${this.codingAgentCmd}" did not start (no pid)`);
    }

    const startedAt = this.now().toISOString();
    this.sessions.set(args.sessionId, {
      child,
      pid,
      startedAt,
      projectId: args.projectId,
      mode: args.mode,
    });

    return mcpSpawnSession.result.parse({ pid, startedAt });
  }

  /**
   * Terminate a tracked session (FR-6, AC4; Story 2.3). Signals the child with
   * SIGTERM; the `exit` listener attached in {@link spawn} removes it from the
   * map (do NOT delete here — that would double-handle). Throws if the id is not
   * tracked so the MCP handler can surface a typed error. `exitCode` is `null`
   * because SIGTERM is asynchronous — the Control Plane only needs the request
   * acknowledged + a timestamp to record the `terminated` transition.
   */
  terminate(sessionId: string): TerminateSessionResult {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) {
      throw new Error(`session ${sessionId} is not running`);
    }
    this.kill(tracked.child, 'SIGTERM');
    return mcpTerminateSession.result.parse({ exitedAt: this.now().toISOString(), exitCode: null });
  }

  /** Ids of the sessions still tracked — the reconcile probe (AC2; Story 2.3). */
  liveSessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** Whether a session id currently has a live tracked process. */
  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** Count of live tracked sessions (observability/tests). */
  get size(): number {
    return this.sessions.size;
  }
}

/**
 * Build a {@link SessionSpawner} from `process.env` with the documented defaults.
 * Used by {@link buildAgentMcpServer} when an explicit spawner isn't injected;
 * `main.ts` passes one built from the validated {@link AgentEnv} instead.
 */
export function defaultSessionSpawner(): SessionSpawner {
  return new SessionSpawner({
    workspaceRoot: process.env.AGENT_WORKSPACE_ROOT ?? defaultWorkspaceRoot(),
    codingAgentCmd: process.env.AGENT_CODING_AGENT_CMD ?? DEFAULT_CODING_AGENT_CMD,
    skipPermissionsFlag: process.env.AGENT_SKIP_PERMISSIONS_FLAG ?? DEFAULT_SKIP_PERMISSIONS_FLAG,
  });
}
