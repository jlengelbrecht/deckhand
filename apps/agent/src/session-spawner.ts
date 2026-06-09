// Coding-Agent session spawner (FR-5, AC1; Story 2.2, extended in 2.4). The
// executor side of the trust edge: the Control Plane mints the `ses_` id and
// decides WHETHER to spawn (cap / reachability / unattended-needs-envelope
// gates); this class only DOES the spawn when commanded via the typed
// `spawnSession` MCP tool. It starts the configured Coding-Agent command in a
// per-project working directory and tracks it by session id so the operator can
// attach a terminal (2.4) and terminate (2.3).
//
// Story 2.4: the session now runs under a `node-pty` PTY (the architecture's
// chosen mechanism — "node-pty for session/terminal PTY") so the web terminal
// attaches to the SESSION'S OWN process and the operator can drive a full
// co-pilot story (FR-7). A bounded per-session scrollback ring buffer is
// replayed on (re)attach so a reconnect shows the LIVE buffer, not a fresh
// shell (AC2) — there is no tmux; the PTY persists with the session.
//
// v1 SIMPLIFICATION: the process starts in `<workspaceRoot>/<projectId>` with no
// repo clone or git-worktree isolation — real checkout is Epic 4 (FR-19-22) and
// sandbox/worktree-per-session is Epic 5 (FR-28). Those land behind this seam.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as nodePty from 'node-pty';
import type { IPty } from 'node-pty';
import { mcpSpawnSession, mcpTerminateSession } from '@deckhand/contracts';
import type { z } from 'zod';

export type SpawnSessionArgs = z.infer<typeof mcpSpawnSession.args>;
export type SpawnSessionResult = z.infer<typeof mcpSpawnSession.result>;
export type TerminateSessionResult = z.infer<typeof mcpTerminateSession.result>;

/** Injectable kill seam (defaults to `pty.kill`) so tests never signal a real process. */
export type KillFn = (pty: IPty, signal: NodeJS.Signals) => void;

/** Documented defaults shared with the env loader (apps/agent/src/config/env.ts). */
export const DEFAULT_CODING_AGENT_CMD = 'claude';
export const DEFAULT_SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions';
/** Initial PTY geometry before the first browser resize corrects it (Story 2.4). */
export const DEFAULT_PTY_COLS = 80;
export const DEFAULT_PTY_ROWS = 24;
/** Recent PTY output retained + replayed on (re)attach (AC2; Story 2.4). */
export const SCROLLBACK_LIMIT_BYTES = 256 * 1024;
/**
 * The default PreToolUse matcher for hook gating (AR-17; Story 2.5): MCP tools +
 * Bash/Edit/Write. Read-only tools (Read/Grep) fall through to Claude's default
 * behaviour. Pipe-separated plain names are exact; `mcp__.*` is a regex matching
 * any MCP tool. [Claude Code hooks matcher syntax, verified 2026-06]
 */
export const DEFAULT_HOOK_MATCHER = 'Bash|Edit|Write|mcp__.*';
/**
 * A generous Claude-side hook timeout (seconds). Claude Code's hook timeout is
 * FAIL-OPEN (the tool proceeds on timeout), so this is only a never-reached
 * backstop — the bridge + Control-Plane TTL always return an explicit decision
 * first (Story 2.5 fail-closed ordering).
 */
export const DEFAULT_HOOK_TIMEOUT_SEC = 3600;
/** Where per-project session working directories live when not configured. */
export function defaultWorkspaceRoot(): string {
  return join(homedir(), '.deckhand', 'workspaces');
}
/** Per-session runtime dir (hook settings, sockets) — NEVER the project/repo tree. */
export function defaultRuntimeDir(): string {
  return join(homedir(), '.deckhand', 'run');
}

/**
 * The default shell command Claude runs as the PreToolUse hook: this Node binary
 * executing the bundled `hook-bridge.js` that sits next to this module in the
 * compiled agent (Story 2.5). Overridable via `AGENT_HOOK_BRIDGE_CMD`. The bridge
 * is fail-closed, so if it can't be resolved/run the gate denies (never opens).
 */
/**
 * Quote a hook-command token for the shell Claude Code runs the `command` string
 * in: a token containing whitespace or a shell metacharacter is wrapped in double
 * quotes with `"` `\` `$` and backtick escaped. So a Node binary or bridge path
 * under e.g. `/opt/My Agent/` no longer splits into the wrong argv (which would
 * silently break the gate) and a crafted install path can't inject shell tokens.
 */
export function shellQuote(token: string): string {
  if (!/[\s"'\\$`]/.test(token)) return token;
  return `"${token.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function defaultHookBridgeCommand(): string {
  const bridgePath = fileURLToPath(new URL('./hooks/hook-bridge.js', import.meta.url));
  return `${shellQuote(process.execPath)} ${shellQuote(bridgePath)}`;
}

/**
 * Build the per-session Claude Code settings object injected via `--settings`
 * (AR-17; Story 2.5). It carries a single `PreToolUse` hook that runs the bundled
 * hook-bridge for every gated tool. Injected per-session at launch so the
 * project's committed `.claude/` is never edited (AC1) and concurrent sessions
 * never share/clobber a global hook config.
 */
export function buildHookSettings(
  bridgeCommand: string,
  matcher: string = DEFAULT_HOOK_MATCHER,
  timeoutSec: number = DEFAULT_HOOK_TIMEOUT_SEC,
): Record<string, unknown> {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher,
          hooks: [{ type: 'command', command: bridgeCommand, timeout: timeoutSec }],
        },
      ],
    },
  };
}

/** Injectable PTY-spawn seam (defaults to `node-pty.spawn`) so tests never launch a real coding agent. */
export type PtySpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; cols: number; rows: number; env: Record<string, string> },
) => IPty;

/**
 * A terminal output sink — the Agent's dial-back WebSocket implements this
 * (Story 2.4). `write` forwards a PTY data chunk to the operator's browser;
 * `close` is called when the PTY exits so the relay/browser learns it ended,
 * carrying the real PTY exit code (`null` only when none is available).
 */
export interface TerminalSink {
  write(data: string): void;
  close(exitCode: number | null): void;
}

export interface SessionSpawnerOptions {
  workspaceRoot: string;
  codingAgentCmd: string;
  skipPermissionsFlag: string;
  /** Per-session runtime dir for the injected `--settings` file (Story 2.5). */
  runtimeDir: string;
  /** Unix-socket path the hook-bridge connects to (injected into the PTY env; Story 2.5). */
  hookSocketPath: string;
  /** Shell command Claude runs as the PreToolUse hook (the bundled bridge; Story 2.5). */
  hookBridgeCommand: string;
  /** Injectable for tests; defaults to `node-pty.spawn`. */
  spawn?: PtySpawnFn;
  /** Injectable for tests; defaults to a recursive mkdir. */
  mkdir?: (dir: string) => void;
  /** Injectable for tests; writes the per-session settings file (default mkdir+writeFile). */
  writeSettings?: (path: string, contents: string) => void;
  /** Injectable for tests; removes a session's settings dir on exit (default recursive rm). */
  removeSettings?: (dir: string) => void;
  /** Injectable for tests; mints the per-session hook nonce (default 32 random hex bytes). */
  randomNonce?: () => string;
  /** Injectable clock for tests; defaults to `new Date()`. */
  now?: () => Date;
  /** Injectable for tests; defaults to `pty.kill(signal)`. */
  kill?: KillFn;
}

/** Bounded ring buffer of recent terminal output, sized in UTF-8 bytes. */
export interface RingBuffer {
  append(data: string): void;
  snapshot(): string;
}

/**
 * Keep the last `limitBytes` UTF-8 bytes of a string, trimmed forward to a
 * character boundary so the result never starts mid-codepoint (a naive UTF-16
 * `slice` can split a surrogate pair / a multibyte glyph and corrupt the first
 * replayed character on reattach).
 */
export function tailWithinBytes(s: string, limitBytes: number): string {
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= limitBytes) return s;
  let start = buf.length - limitBytes;
  // Advance past any UTF-8 continuation bytes (10xxxxxx) to the next char start.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

export function createRingBuffer(limit: number): RingBuffer {
  let chunks: string[] = [];
  let size = 0; // running total in UTF-8 bytes
  return {
    append(data) {
      if (data.length === 0) return;
      chunks.push(data);
      size += Buffer.byteLength(data, 'utf8');
      while (size > limit && chunks.length > 0) {
        if (chunks.length === 1) {
          // A single chunk larger than the cap: keep only its (boundary-safe) tail.
          const kept = tailWithinBytes(chunks[0]!, limit);
          chunks = [kept];
          size = Buffer.byteLength(kept, 'utf8');
          break;
        }
        size -= Buffer.byteLength(chunks.shift()!, 'utf8');
      }
    },
    snapshot() {
      return chunks.join('');
    },
  };
}

interface TrackedSession {
  pty: IPty;
  pid: number;
  startedAt: string;
  projectId: string;
  mode: string;
  buffer: RingBuffer;
  sinks: Set<TerminalSink>;
  /** Flips true on the first attach — drives the "reattached, live" announce (AC2). */
  everAttached: boolean;
  /** Per-session hook-bridge nonce (Story 2.5); null for `unattended` (no hook). */
  hookNonce: string | null;
  /** Per-session `--settings` dir to reap on exit (Story 2.5); null when none was written. */
  settingsDir: string | null;
}

export class SessionSpawner {
  private readonly sessions = new Map<string, TrackedSession>();
  private readonly workspaceRoot: string;
  private readonly codingAgentCmd: string;
  private readonly skipPermissionsFlag: string;
  private readonly runtimeDir: string;
  private readonly hookSocketPath: string;
  private readonly hookBridgeCommand: string;
  private readonly spawnFn: PtySpawnFn;
  private readonly mkdir: (dir: string) => void;
  private readonly writeSettings: (path: string, contents: string) => void;
  private readonly removeSettings: (dir: string) => void;
  private readonly randomNonce: () => string;
  private readonly now: () => Date;
  private readonly kill: KillFn;

  constructor(opts: SessionSpawnerOptions) {
    this.workspaceRoot = opts.workspaceRoot;
    this.codingAgentCmd = opts.codingAgentCmd;
    this.skipPermissionsFlag = opts.skipPermissionsFlag;
    this.runtimeDir = opts.runtimeDir;
    this.hookSocketPath = opts.hookSocketPath;
    this.hookBridgeCommand = opts.hookBridgeCommand;
    this.spawnFn =
      opts.spawn ??
      ((cmd, args, options) =>
        nodePty.spawn(cmd, args, {
          name: 'xterm-256color',
          cwd: options.cwd,
          cols: options.cols,
          rows: options.rows,
          env: options.env,
        }));
    this.mkdir = opts.mkdir ?? ((dir) => void mkdirSync(dir, { recursive: true }));
    this.writeSettings =
      opts.writeSettings ??
      ((path, contents) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents, { mode: 0o600 });
      });
    this.removeSettings =
      opts.removeSettings ?? ((dir) => void rmSync(dir, { recursive: true, force: true }));
    this.randomNonce = opts.randomNonce ?? (() => randomBytes(32).toString('hex'));
    this.now = opts.now ?? (() => new Date());
    this.kill = opts.kill ?? ((pty, signal) => pty.kill(signal));
  }

  /**
   * Start a Coding-Agent process for an already-persisted session id (AC1) under
   * a PTY. Args are validated against the SSOT contract at the boundary. A
   * `normal` session starts the bare command; an `unattended` (skip-permissions)
   * session appends the configured skip flag (FR-5). Returns the OS pid + start
   * time for the Control Plane to record (NFR-6). Throws if the session id is
   * already running or the PTY fails to start. `node-pty` reports `.pid`
   * synchronously, so unlike `child_process.spawn` there is no deferred-ENOENT
   * uncaught-exception hazard — a bad command throws here (mapped below) or the
   * PTY exits and the `onExit` listener drops it from the map.
   */
  spawn(rawArgs: SpawnSessionArgs): SpawnSessionResult {
    const args = mcpSpawnSession.args.parse(rawArgs);
    if (this.sessions.has(args.sessionId)) {
      throw new Error(`session ${args.sessionId} is already running`);
    }

    const cwd = join(this.workspaceRoot, args.projectId);

    // Hook gating (AR-17; Story 2.5). A `normal` (co-pilot) session is gated by the
    // injected PreToolUse hook — so it runs WITHOUT `--dangerously-skip-permissions`
    // (a hook `allow` suppresses Claude's native prompt; the browser is the single
    // approval surface). An `unattended` session keeps the 2.2/2.3 skip-flag
    // behaviour unchanged (Auto-Mode auto-approval is v2 Supervisor scope). The
    // hook config is injected per-session via `--settings`, never into the project's
    // committed `.claude/` (AC1).
    //
    // The filesystem prep (workspace mkdir + settings write) is wrapped so an
    // unwritable runtime dir / ENOSPC surfaces as the SAME typed "failed to spawn"
    // error as a PTY-launch failure, rather than throwing raw out of `spawn()`.
    let cmdArgs: string[];
    let env: Record<string, string> = process.env as Record<string, string>;
    let hookNonce: string | null = null;
    let settingsDir: string | null = null;
    try {
      this.mkdir(cwd);
      if (args.mode === 'unattended') {
        cmdArgs = [this.skipPermissionsFlag];
      } else {
        hookNonce = this.randomNonce();
        settingsDir = join(this.runtimeDir, args.sessionId);
        const settingsPath = join(settingsDir, 'settings.json');
        this.writeSettings(settingsPath, JSON.stringify(buildHookSettings(this.hookBridgeCommand), null, 2));
        cmdArgs = ['--settings', settingsPath];
        env = {
          ...(process.env as Record<string, string>),
          DECKHAND_SESSION_ID: args.sessionId,
          DECKHAND_HOOK_SOCK: this.hookSocketPath,
          DECKHAND_HOOK_NONCE: hookNonce,
        };
      }
    } catch (err) {
      throw new Error(`failed to spawn coding agent: ${(err as Error).message}`);
    }

    let pty: IPty;
    try {
      pty = this.spawnFn(this.codingAgentCmd, cmdArgs, {
        cwd,
        cols: DEFAULT_PTY_COLS,
        rows: DEFAULT_PTY_ROWS,
        env,
      });
    } catch (err) {
      throw new Error(`failed to spawn coding agent: ${(err as Error).message}`);
    }

    const buffer = createRingBuffer(SCROLLBACK_LIMIT_BYTES);
    const sinks = new Set<TerminalSink>();

    // Fan PTY output to the scrollback buffer + every attached sink. A single
    // throwing sink must not starve the buffer or the other sinks.
    pty.onData((data) => {
      buffer.append(data);
      for (const sink of sinks) {
        try {
          sink.write(data);
        } catch {
          // a bad sink is its own concern; keep fanning out
        }
      }
    });

    // The PTY exiting is the single source of truth for liveness: drop the
    // session from the map and close every attached sink so the relay/browser
    // learns it ended (do NOT delete elsewhere — that would double-handle). The
    // real exit code is threaded to each sink so the browser can distinguish a
    // clean from a failed exit (Story 2.4 review).
    pty.onExit(({ exitCode }) => {
      this.sessions.delete(args.sessionId);
      for (const sink of sinks) {
        try {
          sink.close(exitCode ?? null);
        } catch {
          // ignore — teardown best-effort
        }
      }
      sinks.clear();
      // Reap the per-session `--settings` dir (it holds the injected hook config);
      // otherwise stale settings + the minted nonce accumulate on disk across the
      // life of the host (Story 2.5 review). Best-effort — never block teardown.
      if (settingsDir) {
        try {
          this.removeSettings(settingsDir);
        } catch {
          // ignore — a leftover dir is harmless next to a teardown crash
        }
      }
    });

    const pid = pty.pid;
    const startedAt = this.now().toISOString();
    this.sessions.set(args.sessionId, {
      pty,
      pid,
      startedAt,
      projectId: args.projectId,
      mode: args.mode,
      buffer,
      sinks,
      everAttached: false,
      hookNonce,
      settingsDir,
    });

    return mcpSpawnSession.result.parse({ pid, startedAt });
  }

  /**
   * Attach a terminal sink to a session's PTY (FR-7, AC1/AC2; Story 2.4). The
   * bounded scrollback buffer is replayed to the sink FIRST so a reconnect shows
   * the live buffer, not a fresh shell; then live output flows. `reattached` is
   * `true` on any attach after the first — the web announces "reattached, live"
   * for screen readers (UX-DR22). Throws if the session is not running so the
   * caller surfaces a clean error. Returns a `detach` that removes the sink.
   */
  attach(sessionId: string, sink: TerminalSink): { reattached: boolean; detach: () => void } {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) {
      throw new Error(`session ${sessionId} is not running`);
    }
    const reattached = tracked.everAttached;
    tracked.everAttached = true;

    const snapshot = tracked.buffer.snapshot();
    if (snapshot.length > 0) {
      sink.write(snapshot);
    }
    tracked.sinks.add(sink);

    return {
      reattached,
      detach: () => {
        tracked.sinks.delete(sink);
      },
    };
  }

  /** Forward operator input to a session's PTY (FR-7, AC1/AC3; Story 2.4). */
  write(sessionId: string, data: string): void {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) {
      throw new Error(`session ${sessionId} is not running`);
    }
    tracked.pty.write(data);
  }

  /** Resize a session's PTY to the operator terminal geometry (FR-7; Story 2.4). */
  resize(sessionId: string, cols: number, rows: number): void {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) {
      throw new Error(`session ${sessionId} is not running`);
    }
    tracked.pty.resize(cols, rows);
  }

  /**
   * Terminate a tracked session (FR-6, AC4; Story 2.3). Signals the PTY with
   * SIGTERM; the `onExit` listener attached in {@link spawn} removes it from the
   * map and closes attached sinks (do NOT delete here — that would double-handle).
   * Throws if the id is not tracked so the MCP handler can surface a typed error.
   * `exitCode` is `null` because SIGTERM is asynchronous — the Control Plane only
   * needs the request acknowledged + a timestamp to record the `terminated`
   * transition.
   */
  terminate(sessionId: string): TerminateSessionResult {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) {
      throw new Error(`session ${sessionId} is not running`);
    }
    this.kill(tracked.pty, 'SIGTERM');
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

  /**
   * Verify a hook-bridge callback (Story 2.5): the call must name a live session
   * this Agent spawned AND present that session's exact minted nonce. A constant
   * comparison is unnecessary (the nonce is 256-bit random + the caller is already
   * loopback-local), but an unknown session or a wrong nonce is rejected so a
   * stray VM process can't forge an approval. Returns false for `unattended`
   * sessions (no hook nonce was minted).
   */
  verifyHookNonce(sessionId: string, nonce: string): boolean {
    const tracked = this.sessions.get(sessionId);
    return tracked?.hookNonce != null && tracked.hookNonce === nonce;
  }

  /** Count of live tracked sessions (observability/tests). */
  get size(): number {
    return this.sessions.size;
  }
}

/**
 * Build a {@link SessionSpawner} from `process.env` with the documented defaults.
 * Used by {@link buildAgentMcpServer} when an explicit spawner isn't injected;
 * `main.ts` builds one from the validated {@link AgentEnv} ONCE at process scope
 * and reuses it across reconnects so PTY sessions survive an Agent↔CP reconnect
 * (NFR-5; Story 2.4).
 */
export function defaultSessionSpawner(): SessionSpawner {
  const runtimeDir = process.env.AGENT_RUNTIME_DIR ?? defaultRuntimeDir();
  return new SessionSpawner({
    workspaceRoot: process.env.AGENT_WORKSPACE_ROOT ?? defaultWorkspaceRoot(),
    codingAgentCmd: process.env.AGENT_CODING_AGENT_CMD ?? DEFAULT_CODING_AGENT_CMD,
    skipPermissionsFlag: process.env.AGENT_SKIP_PERMISSIONS_FLAG ?? DEFAULT_SKIP_PERMISSIONS_FLAG,
    runtimeDir,
    hookSocketPath: process.env.AGENT_HOOK_SOCKET_PATH ?? join(runtimeDir, 'hooks.sock'),
    hookBridgeCommand: process.env.AGENT_HOOK_BRIDGE_CMD ?? defaultHookBridgeCommand(),
  });
}
