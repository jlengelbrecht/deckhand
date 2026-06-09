// The bundled hook-bridge (FR-13 / AR-17; Story 2.5). Claude Code runs THIS as
// its `PreToolUse` hook `command` (injected per-session via `--settings`). It
// reads the hook payload from stdin, asks the long-lived Per-Host Agent (over the
// Unix socket) for an approve/deny decision, and emits Claude's `permissionDecision`
// on stdout. It holds NO Control-Plane credential — it only talks to the local Agent.
//
// FAIL-CLOSED, independent of Claude Code's hook timeout (which is fail-OPEN — on
// timeout the tool PROCEEDS). The bridge always returns an explicit decision and
// denies on ANY error (bad socket, malformed reply, missing config) so a gated
// tool never slips through.
import { connect } from 'node:net';
import { pathToFileURL } from 'node:url';

/** Upper bound the bridge waits for the Agent's reply (the human-wait TTL is the
 * Control Plane's; this only guards a hung socket — still well under Claude's
 * 3600s fail-open backstop). */
export const BRIDGE_REQUEST_TIMEOUT_MS = 600_000;

/** Claude Code PreToolUse hook output (deny/allow with a reason shown to the agent). */
export function hookOutput(permissionDecision: 'allow' | 'deny', reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision,
      permissionDecisionReason: reason,
    },
  });
}

export interface HookBridgeDeps {
  /** Read the full hook JSON Claude passes on stdin. */
  readStdin: () => Promise<string>;
  env: Record<string, string | undefined>;
  /** Send one request line to the Agent socket and resolve its reply line. */
  sendRequest: (socketPath: string, payloadLine: string, timeoutMs: number) => Promise<string>;
  /** Emit the hook decision JSON (Claude reads stdout). */
  writeStdout: (s: string) => void;
}

/**
 * Run the bridge once. Always writes a decision and resolves (never throws) — any
 * failure path emits `deny` (fail-closed).
 */
export async function runHookBridge(deps: HookBridgeDeps): Promise<void> {
  const deny = (reason: string): void => deps.writeStdout(hookOutput('deny', reason));
  try {
    const raw = await deps.readStdin();
    const hook = JSON.parse(raw) as { tool_name?: unknown; tool_input?: unknown };
    const socketPath = deps.env.DECKHAND_HOOK_SOCK;
    const sessionId = deps.env.DECKHAND_SESSION_ID;
    const nonce = deps.env.DECKHAND_HOOK_NONCE;
    if (!socketPath || !sessionId || !nonce || typeof hook.tool_name !== 'string') {
      deny('Deckhand hook not configured — failed closed');
      return;
    }
    const payload = JSON.stringify({
      deckhandSessionId: sessionId,
      nonce,
      toolName: hook.tool_name,
      toolInput: hook.tool_input ?? {},
    });
    const replyLine = await deps.sendRequest(socketPath, `${payload}\n`, BRIDGE_REQUEST_TIMEOUT_MS);
    const decision = JSON.parse(replyLine) as { decision?: unknown; reason?: unknown };
    const reason = typeof decision.reason === 'string' ? decision.reason : undefined;
    if (decision.decision === 'approve') {
      deps.writeStdout(hookOutput('allow', reason ?? 'Approved by operator'));
    } else {
      deny(reason ?? 'Denied by operator');
    }
  } catch {
    deny('Deckhand approval unavailable — failed closed');
  }
}

/** Default stdin reader — drain process.stdin to a string. */
function readProcessStdin(): Promise<string> {
  return new Promise<string>((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

/** Default Unix-socket request — connect, send one line, resolve the reply line. */
function sendSocketRequest(socketPath: string, payloadLine: string, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(socketPath);
    let buf = '';
    let settled = false;
    const done = (err: Error | null, line?: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(line ?? '');
    };
    const timer = setTimeout(() => done(new Error('bridge request timed out')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(payloadLine));
    socket.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timer);
        done(null, buf.slice(0, nl));
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      done(err);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      done(new Error('bridge socket closed before reply'));
    });
  });
}

/* c8 ignore start — the process entrypoint is exercised via the E2E harness. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runHookBridge({
    readStdin: readProcessStdin,
    env: process.env,
    sendRequest: sendSocketRequest,
    writeStdout: (s) => process.stdout.write(s),
  }).then(() => process.exit(0));
}
/* c8 ignore stop */
