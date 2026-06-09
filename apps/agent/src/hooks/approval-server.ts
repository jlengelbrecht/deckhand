// Agent-side hook-gate approval server (FR-13 / AR-17; Story 2.5). The concrete
// callback mechanism the architecture deferred to the co-pilot story.
//
// On the VM, Claude Code's `PreToolUse` hook runs the bundled hook-bridge, which
// connects to THIS server over a Unix-domain socket (loopback IPC — NOT a network
// port, so AR-7's no-inbound-port edge holds) and blocks for an approve/deny
// decision. The server registers the gate as `pending` and hands it to the
// Control Plane via the `awaitApproval` long-poll (CP→Agent — the CP stays the
// MCP client; no role inversion). The decision arrives via `resolveApproval`,
// which settles the bridge's blocked call.
//
// Fail-closed: the *human-wait* TTL is owned by the Control Plane; this server
// only fail-closes on TRANSPORT loss — a pending the CP never claims (its
// `awaitApproval` is absent because the MCP channel is down) is denied after a
// short bound so the bridge never hangs.
import { createServer, type Server, type Socket } from 'node:net';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  APPROVAL_RULE_SIGNATURE_MAX,
  APPROVAL_TOOL_SUMMARY_MAX,
  id,
  type PendingApproval,
} from '@deckhand/contracts';

/** Truncate an agent-derived string to its contract cap so a legit-but-huge value
 *  is BOUNDED (with an ellipsis marker) rather than fail-closed-REJECTED by the
 *  PendingApproval schema — which would break the gate. */
function clampTo(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * Max bytes of a Unix `sun_path` is 108 (incl. the NUL terminator) on Linux, 104
 * on macOS. We guard at 104 so an over-long socket path fails with a clear,
 * actionable error instead of a cryptic `EINVAL`/`ENAMETOOLONG` from `listen`.
 */
export const MAX_SOCKET_PATH_BYTES = 104;
/** Hard cap on a single bridge request line — anything larger is a buggy/hostile peer. */
const MAX_REQUEST_LINE_BYTES = 64 * 1024;
/** Idle bound for a connected bridge that never completes a request line (fail-closed leak guard). */
const DEFAULT_CONNECTION_TIMEOUT_MS = 30_000;

/** The decision returned to the blocked hook-bridge. */
export interface BridgeDecision {
  decision: 'approve' | 'deny';
  reason?: string;
}

/** What the hook-bridge sends over the socket (one newline-delimited JSON line). */
export interface BridgeRequest {
  deckhandSessionId: string;
  nonce: string;
  toolName: string;
  toolInput: unknown;
}

interface PendingEntry {
  approval: PendingApproval;
  ruleSignature: string;
  settle: (d: BridgeDecision) => void;
  claimed: boolean;
  /**
   * The single active fail-closed timer. While UNCLAIMED it is the no-consumer
   * bound (the CP never long-polled); once CLAIMED it is re-armed to the longer
   * claim-timeout backstop (the CP took it but never resolved). Either firing
   * denies the bridge and deletes the entry, so a pending can never leak.
   */
  timer: ReturnType<typeof setTimeout> | null;
}

/** A waiting `awaitApproval` long-poll consumer. */
interface Waiter {
  resolve: (a: PendingApproval | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ApprovalServerOptions {
  /** Verify a bridge callback names a live session + presents its minted nonce. */
  verifySession: (sessionId: string, nonce: string) => boolean;
  /** Injectable clock (default `new Date()`). */
  now?: () => Date;
  /** Injectable id minter (default `id.approval.generate`). */
  randomId?: () => string;
  /** Fail-closed bound for a pending with no CP consumer (default 10s). */
  noConsumerMs?: number;
  /**
   * Fail-closed backstop after the CP has CLAIMED a pending but never resolves it
   * (CP crash mid-decision). Default 5min — above any sane CP human-wait TTL yet
   * below the bridge's 600s ceiling, so the bridge always gets an explicit deny.
   */
  claimTimeoutMs?: number;
  /** Idle bound for a connected bridge that never sends a full request line (default 30s). */
  connectionTimeoutMs?: number;
  /**
   * Sink for late server `error` events (post-bind). Without it an emitted server
   * `error` would be an unhandled event and crash the long-lived Agent. Default
   * swallows; `main.ts` injects a logger.
   */
  onError?: (err: Error) => void;
}

/**
 * Derive the human one-liner + the canonical always-allow match key for a tool
 * call (Story 2.5). v1 is conservative exact-match: an MCP tool matches by name
 * (signature ""), Bash by its exact command, Edit/Write by file path, everything
 * else by canonical JSON of its input. Coarser/glob matching is deferred.
 */
export function describeTool(toolName: string, toolInput: unknown): { summary: string; signature: string } {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const out = (summary: string, signature: string): { summary: string; signature: string } => ({
    // Bound to the contract caps — a multi-KB command / JSON input would otherwise
    // fail the PendingApproval schema and break the gate (Story 2.5 review).
    summary: clampTo(summary, APPROVAL_TOOL_SUMMARY_MAX),
    signature: clampTo(signature, APPROVAL_RULE_SIGNATURE_MAX),
  });
  if (toolName.startsWith('mcp__')) {
    return out(toolName, '');
  }
  if (toolName === 'Bash' && typeof input.command === 'string') {
    return out(`Bash: \`${input.command}\``, input.command);
  }
  if ((toolName === 'Edit' || toolName === 'Write') && typeof input.file_path === 'string') {
    return out(`${toolName}: ${input.file_path}`, input.file_path);
  }
  return out(toolName, JSON.stringify(input));
}

export class ApprovalServer {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly waiters: Waiter[] = [];
  private readonly verifySession: (sessionId: string, nonce: string) => boolean;
  private readonly now: () => Date;
  private readonly randomId: () => string;
  private readonly noConsumerMs: number;
  private readonly claimTimeoutMs: number;
  private readonly connectionTimeoutMs: number;
  private readonly onError: (err: Error) => void;
  private server: Server | null = null;
  private socketPath: string | null = null;

  constructor(opts: ApprovalServerOptions) {
    this.verifySession = opts.verifySession;
    this.now = opts.now ?? (() => new Date());
    this.randomId = opts.randomId ?? (() => id.approval.generate());
    this.noConsumerMs = opts.noConsumerMs ?? 10_000;
    this.claimTimeoutMs = opts.claimTimeoutMs ?? 300_000;
    this.connectionTimeoutMs = opts.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
    this.onError = opts.onError ?? (() => {});
  }

  /**
   * (Re)arm the entry's single fail-closed timer. Clears any existing timer first,
   * so the no-consumer→claimed transition cleanly swaps the short bound for the
   * longer backstop. On fire: deny the bridge and delete the entry (no leak).
   */
  private armTimer(entry: PendingEntry, ms: number, reason: string): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      const live = this.pending.get(entry.approval.approvalId);
      if (live) {
        this.pending.delete(entry.approval.approvalId);
        live.settle({ decision: 'deny', reason });
      }
    }, ms);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  }

  /**
   * Register a gated tool call and block until it is resolved (by the CP, or
   * fail-closed). Returns the decision the bridge turns into Claude's
   * `permissionDecision`. An unknown session / wrong nonce is denied immediately.
   */
  requestApproval(req: BridgeRequest): Promise<BridgeDecision> {
    if (!this.verifySession(req.deckhandSessionId, req.nonce)) {
      return Promise.resolve({ decision: 'deny', reason: 'unrecognized session — failed closed' });
    }
    const { summary, signature } = describeTool(req.toolName, req.toolInput);
    const approvalId = this.randomId();
    const approval: PendingApproval = {
      approvalId,
      sessionId: req.deckhandSessionId,
      toolName: req.toolName,
      toolSummary: summary,
      ruleSignature: signature,
      requestedAt: this.now().toISOString(),
    };

    return new Promise<BridgeDecision>((resolve) => {
      const entry: PendingEntry = { approval, ruleSignature: signature, settle: resolve, claimed: false, timer: null };
      this.pending.set(approvalId, entry);

      // Hand off to a waiting long-poll consumer if one is parked (the CP now owns
      // the wait → arm the longer claim backstop); else arm the short no-consumer
      // bound. Either way a fail-closed timer is always armed, so a pending can
      // never sit forever — and the bridge always gets an explicit deny.
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        entry.claimed = true;
        this.armTimer(entry, this.claimTimeoutMs, 'approval not resolved in time — failed closed');
        waiter.resolve(approval);
      } else {
        this.armTimer(entry, this.noConsumerMs, 'control plane unreachable — failed closed');
      }
    });
  }

  /**
   * The `awaitApproval` long-poll body (Story 2.5): return the oldest unclaimed
   * pending immediately, else park until one arrives or `timeoutMs` elapses
   * (then `null`). Claiming clears the entry's fail-closed timer — the CP now owns
   * the wait.
   */
  takePending(timeoutMs: number): Promise<PendingApproval | null> {
    for (const entry of this.pending.values()) {
      if (!entry.claimed) {
        entry.claimed = true;
        // Swap the short no-consumer bound for the longer claim backstop: the CP
        // now owns the human-wait, but if it never resolves (crash mid-decision)
        // this still fail-closes the bridge and reaps the entry.
        this.armTimer(entry, this.claimTimeoutMs, 'approval not resolved in time — failed closed');
        return Promise.resolve(entry.approval);
      }
    }
    return new Promise<PendingApproval | null>((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          resolve(null);
        }, timeoutMs),
      };
      if (typeof waiter.timer.unref === 'function') waiter.timer.unref();
      this.waiters.push(waiter);
    });
  }

  /**
   * Deliver a decision (Story 2.5). Settles the blocked bridge call. Idempotent:
   * an unknown / already-resolved id returns `{ applied: false }`.
   */
  resolve(approvalId: string, decision: 'approve' | 'deny', reason?: string): { applied: boolean } {
    const entry = this.pending.get(approvalId);
    if (!entry) return { applied: false };
    this.pending.delete(approvalId);
    if (entry.timer) clearTimeout(entry.timer);
    entry.settle({ decision, reason });
    return { applied: true };
  }

  /** The rule signature recorded for a pending (used by tests / introspection). */
  signatureOf(approvalId: string): string | undefined {
    return this.pending.get(approvalId)?.ruleSignature;
  }

  /** Number of registered (unresolved) pendings — observability/tests. */
  get size(): number {
    return this.pending.size;
  }

  /** Handle one bridge connection: read its request line, reply with the decision. */
  private async onConnection(socket: Socket): Promise<void> {
    socket.setEncoding('utf8');
    // A bridge that connects but never completes a request line (or floods bytes
    // without a newline) must not leak a socket or grow the buffer unbounded: bound
    // the idle time and the line size, and just drop the connection (the bridge
    // fail-closes on the dropped socket — no reply needed).
    socket.setTimeout(this.connectionTimeoutMs, () => socket.destroy());
    let buf = '';
    const onData = (chunk: string): void => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) {
        if (Buffer.byteLength(buf, 'utf8') > MAX_REQUEST_LINE_BYTES) {
          socket.off('data', onData);
          socket.destroy();
        }
        return;
      }
      socket.off('data', onData);
      const line = buf.slice(0, nl);
      let req: BridgeRequest | null = null;
      try {
        req = JSON.parse(line) as BridgeRequest;
      } catch {
        req = null;
      }
      const reply = (d: BridgeDecision): void => {
        try {
          socket.end(`${JSON.stringify(d)}\n`);
        } catch {
          // best-effort — the bridge fail-closes on a broken socket anyway
        }
      };
      // Validate ALL three fields the verify step depends on (session, nonce,
      // toolName) at the socket boundary — a missing/non-string nonce must be a
      // clean malformed-request deny, not a value that only fails closed by luck of
      // a later `===` mismatch.
      if (
        !req ||
        typeof req.deckhandSessionId !== 'string' ||
        typeof req.nonce !== 'string' ||
        typeof req.toolName !== 'string'
      ) {
        reply({ decision: 'deny', reason: 'malformed hook request — failed closed' });
        return;
      }
      void this.requestApproval(req).then(reply, () =>
        reply({ decision: 'deny', reason: 'approval error — failed closed' }),
      );
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  }

  /** Bind the Unix socket the bundled hook-bridge connects to (loopback IPC). */
  start(socketPath: string): Promise<void> {
    // Fail with an actionable message rather than a cryptic kernel error when the
    // path exceeds the `sun_path` limit (long $HOME / runtime dir). main.ts logs
    // this prominently — gating is then universally fail-closed (safe but broken).
    if (Buffer.byteLength(socketPath, 'utf8') > MAX_SOCKET_PATH_BYTES) {
      return Promise.reject(
        new Error(
          `hook socket path is too long (${Buffer.byteLength(socketPath, 'utf8')} > ${MAX_SOCKET_PATH_BYTES} bytes): ${socketPath} — set AGENT_HOOK_SOCKET_PATH to a shorter path`,
        ),
      );
    }
    this.socketPath = socketPath;
    const dir = dirname(socketPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // `mode` on mkdirSync only applies to a NEWLY created dir; tighten an existing
    // one explicitly so the runtime dir is never group/world-traversable.
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best-effort — a non-owned pre-existing dir is the operator's call
    }
    // Remove a stale socket from a previous run so `listen` doesn't EADDRINUSE.
    try {
      rmSync(socketPath, { force: true });
    } catch {
      // ignore
    }
    const server = createServer((socket) => void this.onConnection(socket));
    this.server = server;
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        // The UDS file is created with the process umask (often group/world
        // connectable); tighten it to owner-only so only same-user procs reach it.
        try {
          chmodSync(socketPath, 0o600);
        } catch {
          // best-effort — forging is still gated by the 256-bit nonce
        }
        // Keep a PERSISTENT error handler past bind: a late server `error` (socket
        // removed/permission change at runtime) would otherwise be an unhandled
        // event and crash the long-lived Agent. Route it to the injected sink.
        server.on('error', (err) => this.onError(err));
        // Don't let the listening socket alone keep the process alive — the MCP
        // channel is what keeps the Agent running (and tests must exit cleanly).
        if (typeof server.unref === 'function') server.unref();
        resolve();
      });
    });
  }

  /** Stop listening and remove the socket file. */
  async stop(): Promise<void> {
    // Drain any in-flight pendings FIRST so blocked bridges get an explicit
    // deny-on-shutdown instead of hanging until their own 600s timeout.
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.settle({ decision: 'deny', reason: 'agent shutting down — failed closed' });
    }
    this.pending.clear();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.socketPath) {
      try {
        rmSync(this.socketPath, { force: true });
      } catch {
        // ignore
      }
    }
  }
}
