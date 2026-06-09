import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { type AgentEnv, loadEnvOrExit } from './config/env.js';
import { AGENT_VERSION, buildAgentMcpServer } from './mcp-server.js';
import { ApprovalServer } from './hooks/approval-server.js';
import { SessionSpawner } from './session-spawner.js';
import { WsTunnelTransport } from './transport/ws-tunnel-transport.js';

// The Per-Host Agent (FR-4, AR-7). It shares ONLY @deckhand/contracts and dials
// OUT to the Control Plane over an authenticated MCP channel; the Dev VM opens no
// inbound port (AC2). The Agent runs the MCP *server* (it serves the typed tools)
// even though it is the side that dials. On any disconnect it reconnects with
// jittered exponential backoff and re-runs the MCP handshake (NFR-5). Secrets are
// never logged.

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;

/**
 * Equal-jitter exponential backoff (NFR-5): the deterministic component grows
 * `1s, 2s, 4s … ` capped at 30s, and the jittered component adds up to the same
 * again — so each delay lands in `[base/2, base]` of the capped value. Pure +
 * injectable RNG so the schedule is unit-testable.
 */
export function computeBackoff(attempt: number, random: () => number = Math.random): number {
  const capped = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt));
  const half = capped / 2;
  return Math.round(half + random() * half);
}

/**
 * Strip secrets from a string before it reaches a log sink (NFR-1/NFR-6): the
 * opaque `dk_…` token and any `Authorization: Bearer …` value are replaced with a
 * redaction marker so a stray error message can never leak the credential.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/dk_[A-Za-z0-9._-]+/g, 'dk_[redacted]')
    .replace(/(bearer\s+)\S+/gi, '$1[redacted]');
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface AgentLogger {
  log(level: LogLevel, msg: string, fields?: Record<string, unknown>): void;
}

/**
 * Structured JSON logger with a per-process correlation id (NFR-6). Every line is
 * passed through {@link redactSecrets}, so even an accidental token in a field or
 * message is scrubbed before it is written.
 */
export function createLogger(
  minLevel: LogLevel,
  correlationId: string,
  write: (line: string) => void = (l) => console.log(l),
): AgentLogger {
  return {
    log(level, msg, fields) {
      if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) return;
      const entry = { level, msg, correlationId, ...fields };
      write(redactSecrets(JSON.stringify(entry)));
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface RunOptions {
  /** Stop after the first connection lifecycle (used by tests). */
  once?: boolean;
  random?: () => number;
  write?: (line: string) => void;
  /**
   * Resolve the token to present on each attempt. The default returns the
   * boot-time `env.agentToken`; inject a resolver that re-reads from disk to pick
   * up a rotated token without a process restart.
   */
  readToken?: () => string;
}

/**
 * Compute the next backoff attempt counter (NFR-5). A genuinely ESTABLISHED
 * session (the MCP handshake completed) resets the counter so the next reconnect
 * is fast; a lifecycle that opened the socket but never handshook — or never
 * opened at all — keeps climbing toward the 30s cap, so a persistently failing
 * peer is NOT hammered in a tight loop. Pure so the policy is unit-testable.
 */
export function nextAttempt(established: boolean, attempt: number): number {
  return established ? 0 : attempt + 1;
}

/**
 * One connection lifecycle: dial out with the bearer in the upgrade header, wrap
 * the socket in the MCP transport, connect the MCP server, and resolve when the
 * socket closes. Resolves `true` only if the MCP handshake actually completed
 * (an established session); resolves `false` for an opened-but-never-handshook
 * lifecycle. Rejects only if the socket errors BEFORE opening.
 */
function connectOnce(
  env: AgentEnv,
  token: string,
  spawner: SessionSpawner,
  approvals: ApprovalServer,
  logger: AgentLogger,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const socket = new WebSocket(env.controlPlaneWsUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    let opened = false;
    let established = false;
    let settled = false;
    const settle = (result: boolean): void => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    socket.on('open', () => {
      opened = true;
      // The spawner is process-lifetime (built once in runAgent) so PTY sessions
      // survive an Agent↔CP reconnect (NFR-5; Story 2.4). The terminal dial-back
      // reuses this attempt's token + the configured terminal-ingest URL.
      const server = buildAgentMcpServer({
        hostId: env.hostId,
        agentVersion: AGENT_VERSION,
        spawner,
        terminal: { terminalWsUrl: env.controlPlaneTerminalWsUrl, token },
        // Desktop transport is configured only when this host advertises remote
        // desktop (Story 2.6); otherwise openDesktopStream stays inert and the
        // capability is reported as `null` (terminal-only fallback).
        desktop: env.remoteDesktopType
          ? {
              desktopWsUrl: env.controlPlaneDesktopWsUrl,
              token,
              vncTarget: env.vncTarget,
            }
          : undefined,
        remoteDesktopType: env.remoteDesktopType ?? null,
        approvals,
      });
      server.connect(new WsTunnelTransport(socket)).then(
        () => {
          established = true;
          logger.log('info', 'agent registered; serving MCP tools', { hostId: env.hostId });
        },
        (err: unknown) => {
          logger.log('error', 'mcp handshake failed', { error: String((err as Error)?.message ?? err) });
          socket.close();
        },
      );
    });
    socket.on('close', (code: number) => {
      logger.log('warn', 'control-plane channel closed', { code });
      settle(established);
    });
    socket.on('error', (err: Error) => {
      logger.log('error', 'control-plane channel error', { error: err.message });
      // Pre-open error → reject (no lifecycle). Post-open error → settle even if
      // no `close` follows, so the run loop can never hang waiting on a dead socket.
      if (!opened) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      } else {
        settle(established);
      }
    });
  });
}

/**
 * The Agent's run loop (NFR-5). Reconnects forever with jittered exponential
 * backoff. Each cycle re-resolves the token (see {@link RunOptions.readToken})
 * and re-runs the MCP handshake. Backoff resets only after a genuinely
 * established session — see {@link nextAttempt}. `once` short-circuits after a
 * single lifecycle for tests.
 */
export async function runAgent(env: AgentEnv, opts: RunOptions = {}): Promise<void> {
  const readToken = opts.readToken ?? (() => env.agentToken);
  let attempt = 0;

  // Built ONCE at process scope (Story 2.4/2.5): the tracked PTY sessions + their
  // scrollback AND the hook-gate approval registry survive an Agent↔CP socket
  // reconnect, so a reattach shows the live buffer (AC2) and a gate pending across
  // a blip still resolves once the CP re-issues its `awaitApproval` long-poll.
  const spawner = new SessionSpawner({
    workspaceRoot: env.workspaceRoot,
    codingAgentCmd: env.codingAgentCmd,
    skipPermissionsFlag: env.skipPermissionsFlag,
    runtimeDir: env.runtimeDir,
    hookSocketPath: env.hookSocketPath,
    hookBridgeCommand: env.hookBridgeCommand,
  });
  // A process-lifetime logger for the approval server (it outlives any single CP
  // connection), so its fail-closed bounds + late socket errors are observable.
  const approvalLogger = createLogger(env.logLevel, randomUUID(), opts.write);
  const approvals = new ApprovalServer({
    verifySession: (sessionId, nonce) => spawner.verifyHookNonce(sessionId, nonce),
    noConsumerMs: env.approvalNoConsumerMs,
    claimTimeoutMs: env.approvalClaimTimeoutMs,
    // A late server `error` (post-bind) is logged, never thrown — it must not crash
    // the long-lived Agent (which would also drop every live terminal session).
    onError: (err) =>
      approvalLogger.log('error', 'hook approval socket error', { error: redactSecrets(err.message) }),
  });
  // Bind the hook-bridge Unix socket once. A bind failure is logged but NOT fatal:
  // with no socket, bridges can't connect and every gated call fails closed (safe)
  // — but co-pilot gating is then UNIVERSALLY broken, so log it loudly so an
  // operator can see why no approval prompts ever appear.
  try {
    await approvals.start(env.hookSocketPath);
  } catch (err) {
    approvalLogger.log('error', 'hook approval socket failed to bind — co-pilot gating disabled (all gated calls fail closed)', {
      error: redactSecrets(String((err as Error)?.message ?? err)),
      socketPath: env.hookSocketPath,
    });
  }

  for (;;) {
    const correlationId = randomUUID();
    const logger = createLogger(env.logLevel, correlationId, opts.write);
    logger.log('info', 'dialling control plane', { url: env.controlPlaneWsUrl, attempt });
    let established = false;
    try {
      established = await connectOnce(env, readToken(), spawner, approvals, logger);
    } catch (err) {
      logger.log('error', 'connection attempt failed', {
        error: redactSecrets(String((err as Error)?.message ?? err)),
      });
    }
    if (opts.once) return;
    attempt = nextAttempt(established, attempt);
    await sleep(computeBackoff(attempt, opts.random));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = loadEnvOrExit();
  void runAgent(env);
}
