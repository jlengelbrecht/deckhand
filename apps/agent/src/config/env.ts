// Runtime environment configuration for the Per-Host Agent (FR-4, NFR-2).
//
// Mirrors the Control Plane's env loader: a pure Zod validation that NEVER exits
// the process (so it is unit-testable) plus a fail-fast `loadEnvOrExit` used at
// boot. A missing/malformed required variable names the offending variable and
// exits 1 rather than dialling out half-configured. The bearer token is a secret
// — its VALUE is never echoed in any error message (only the variable name).
import { join } from 'node:path';
import { z } from 'zod';
import { hostIdSchema } from '@deckhand/contracts';
import {
  DEFAULT_CODING_AGENT_CMD,
  DEFAULT_SKIP_PERMISSIONS_FLAG,
  defaultHookBridgeCommand,
  defaultRuntimeDir,
  defaultWorkspaceRoot,
} from '../session-spawner.js';

const envSchema = z.object({
  // Required: the Control Plane's outbound MCP endpoint, e.g.
  // `wss://deckhand.example/api/v1/agents/connect`. Must be a ws(s) URL — the
  // Agent dials OUT here and opens no inbound port (AR-7, AC2).
  CONTROL_PLANE_WS_URL: z
    .string({ message: 'CONTROL_PLANE_WS_URL is required (a ws:// or wss:// URL)' })
    .min(1, 'CONTROL_PLANE_WS_URL is required (a ws:// or wss:// URL)')
    .refine(
      (v) => {
        // A real parse (not just a scheme prefix) so `wss://` with no host is
        // rejected here rather than throwing at dial time.
        try {
          const u = new URL(v);
          return (u.protocol === 'ws:' || u.protocol === 'wss:') && u.host.length > 0;
        } catch {
          return false;
        }
      },
      { message: 'CONTROL_PLANE_WS_URL must be a ws:// or wss:// URL' },
    ),
  // Required: the opaque `dk_…` scoped token (scope `agents:connect`). Presented
  // in the upgrade `Authorization` header. SECRET — never logged or echoed.
  DECKHAND_AGENT_TOKEN: z
    .string({ message: 'DECKHAND_AGENT_TOKEN is required (a dk_ scoped token)' })
    .min(1, 'DECKHAND_AGENT_TOKEN is required (a dk_ scoped token)')
    .refine((v) => v.startsWith('dk_'), {
      message: 'DECKHAND_AGENT_TOKEN must be a dk_ scoped token',
    }),
  // Required: the registered host this Agent claims to be (`host_…` ULID). The
  // Control Plane validates it against the token owner before registering (AC3).
  DECKHAND_HOST_ID: hostIdSchema,
  // Optional (Story 2.4): the Control Plane terminal-ingest endpoint the Agent
  // dials back for a web-terminal PTY stream (FR-7). Defaults to the connect URL
  // with `/agents/connect` swapped for `/agents/terminal` (same host + creds).
  // Must be a ws(s) URL — the dial-back is outbound, like the MCP channel (AC2).
  CONTROL_PLANE_TERMINAL_WS_URL: z
    .string()
    .refine(
      (v) => {
        try {
          const u = new URL(v);
          return (u.protocol === 'ws:' || u.protocol === 'wss:') && u.host.length > 0;
        } catch {
          return false;
        }
      },
      { message: 'CONTROL_PLANE_TERMINAL_WS_URL must be a ws:// or wss:// URL' },
    )
    .optional(),
  // Optional (Story 2.6): the Control Plane desktop-ingest endpoint the Agent
  // dials back for a remote-desktop (noVNC) stream (FR-8). Defaults to the connect
  // URL with `/agents/connect` swapped for `/agents/remote-desktop` (same host +
  // creds). Must be a ws(s) URL — the dial-back is outbound, like the MCP channel.
  CONTROL_PLANE_DESKTOP_WS_URL: z
    .string()
    .refine(
      (v) => {
        try {
          const u = new URL(v);
          return (u.protocol === 'ws:' || u.protocol === 'wss:') && u.host.length > 0;
        } catch {
          return false;
        }
      },
      { message: 'CONTROL_PLANE_DESKTOP_WS_URL must be a ws:// or wss:// URL' },
    )
    .optional(),
  // Optional (Story 2.6): the LOCAL VNC server the Agent proxies for the desktop
  // pane, `host:port` (or a bare host → default port 5900). Defaults to the
  // loopback VNC default. The Agent dials this over plain TCP from the VM itself —
  // it is never exposed and never logged. Validated to a real host:port here so a
  // malformed value fails fast at boot, not as a `net.connect(NaN)` throw at dial.
  DECKHAND_VNC_TARGET: z
    .string()
    .min(1)
    .refine(
      (v) => {
        const idx = v.lastIndexOf(':');
        if (idx <= 0) return true; // bare host → the broker applies the default port
        const host = v.slice(0, idx);
        const port = Number(v.slice(idx + 1));
        return host.length > 0 && Number.isInteger(port) && port >= 1 && port <= 65535;
      },
      { message: 'DECKHAND_VNC_TARGET must be a host or host:port (port 1-65535)' },
    )
    .default('127.0.0.1:5900'),
  // Optional (Story 2.6): the host's remote-desktop capability the Agent advertises
  // in its reportHealth reply. Unset ⇒ no remote desktop (terminal-only fallback);
  // `vnc` is rendered in v1, `rdp` is reserved/config-only.
  DECKHAND_REMOTE_DESKTOP_TYPE: z
    .enum(['vnc', 'rdp'], { message: 'DECKHAND_REMOTE_DESKTOP_TYPE must be vnc or rdp' })
    .optional(),
  // Optional: log verbosity. Defaults to `info`.
  AGENT_LOG_LEVEL: z
    .enum(['debug', 'info', 'warn', 'error'], {
      message: 'AGENT_LOG_LEVEL must be one of: debug, info, warn, error',
    })
    .default('info'),
  // Optional (Story 2.2): session-spawner configuration. The Coding-Agent process
  // starts in `<AGENT_WORKSPACE_ROOT>/<projectId>`; `unattended` sessions append
  // the skip-permissions flag (FR-5). All have documented defaults.
  AGENT_WORKSPACE_ROOT: z.string().min(1).default(defaultWorkspaceRoot()),
  AGENT_CODING_AGENT_CMD: z.string().min(1).default(DEFAULT_CODING_AGENT_CMD),
  AGENT_SKIP_PERMISSIONS_FLAG: z.string().min(1).default(DEFAULT_SKIP_PERMISSIONS_FLAG),
  // Optional (Story 2.5): hook-gating runtime. Per-session `--settings` files +
  // the hook-bridge Unix socket live under AGENT_RUNTIME_DIR (NOT the project
  // tree). AGENT_HOOK_SOCKET_PATH defaults to `<runtime>/hooks.sock`;
  // AGENT_HOOK_BRIDGE_CMD is the shell command Claude runs as the PreToolUse hook
  // (defaults to this Node binary executing the bundled hook-bridge).
  AGENT_RUNTIME_DIR: z.string().min(1).default(defaultRuntimeDir()),
  AGENT_HOOK_SOCKET_PATH: z.string().min(1).optional(),
  AGENT_HOOK_BRIDGE_CMD: z.string().min(1).default(defaultHookBridgeCommand()),
  // Optional (Story 2.5): the two fail-closed transport bounds the approval server
  // applies (the *human-wait* TTL is the Control Plane's, NOT these). NO_CONSUMER is
  // how long a pending may sit with no `awaitApproval` consumer (CP channel down)
  // before it denies; CLAIM_TIMEOUT is the backstop after the CP has CLAIMED a
  // pending but never resolves it (CP crash mid-decision) — deliberately above any
  // sane CP TTL yet below the bridge's 600s ceiling so the bridge always gets an
  // explicit deny rather than a raw socket timeout.
  AGENT_APPROVAL_NO_CONSUMER_MS: z.coerce.number().int().positive().default(10_000),
  AGENT_APPROVAL_CLAIM_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
});

/**
 * Derive the terminal-ingest dial-back URL from the MCP connect URL when not
 * explicitly configured (Story 2.4): swap a trailing `/agents/connect` for
 * `/agents/terminal`, else fall back to the canonical `/api/v1/agents/terminal`
 * on the same host/scheme.
 */
export function deriveTerminalWsUrl(connectUrl: string): string {
  const u = new URL(connectUrl);
  u.pathname = u.pathname.endsWith('/agents/connect')
    ? u.pathname.replace(/\/agents\/connect$/, '/agents/terminal')
    : '/api/v1/agents/terminal';
  return u.toString();
}

/**
 * Derive the desktop-ingest dial-back URL from the MCP connect URL when not
 * explicitly configured (Story 2.6): swap a trailing `/agents/connect` for
 * `/agents/remote-desktop`, else fall back to the canonical
 * `/api/v1/agents/remote-desktop` on the same host/scheme.
 */
export function deriveDesktopWsUrl(connectUrl: string): string {
  const u = new URL(connectUrl);
  u.pathname = u.pathname.endsWith('/agents/connect')
    ? u.pathname.replace(/\/agents\/connect$/, '/agents/remote-desktop')
    : '/api/v1/agents/remote-desktop';
  return u.toString();
}

/** Validated, camelCase Agent configuration. */
export interface AgentEnv {
  controlPlaneWsUrl: string;
  /** Control Plane terminal-ingest endpoint the Agent dials back (Story 2.4). */
  controlPlaneTerminalWsUrl: string;
  /** Control Plane desktop-ingest endpoint the Agent dials back (Story 2.6). */
  controlPlaneDesktopWsUrl: string;
  /** `host:port` of the LOCAL VNC server the Agent proxies for the desktop pane (Story 2.6). */
  vncTarget: string;
  /** Remote-desktop capability the Agent advertises; `undefined` = none (Story 2.6). */
  remoteDesktopType?: 'vnc' | 'rdp';
  /** The `dk_…` scoped bearer token. SECRET — never log this. */
  agentToken: string;
  hostId: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Root under which per-project session working directories are created (Story 2.2). */
  workspaceRoot: string;
  /** The Coding-Agent command to spawn (default `claude`). */
  codingAgentCmd: string;
  /** Flag appended for `unattended` (skip-permissions) sessions (FR-5). */
  skipPermissionsFlag: string;
  /** Per-session hook-gating runtime dir (settings files; Story 2.5). */
  runtimeDir: string;
  /** Unix socket the hook-bridge connects to (Story 2.5). */
  hookSocketPath: string;
  /** Shell command Claude runs as the PreToolUse hook (the bundled bridge; Story 2.5). */
  hookBridgeCommand: string;
  /** Fail-closed bound for a pending with no CP `awaitApproval` consumer (Story 2.5). */
  approvalNoConsumerMs: number;
  /** Fail-closed backstop after the CP claims a pending but never resolves it (Story 2.5). */
  approvalClaimTimeoutMs: number;
}

export type ValidateEnvResult =
  | { success: true; env: AgentEnv }
  | { success: false; message: string };

/**
 * Validate the given environment source (defaults to `process.env`). Pure — it
 * never exits — so it is unit-testable. Returns either the parsed {@link AgentEnv}
 * or a human-readable message naming each offending variable. No secret VALUES
 * are echoed (only variable names + generic messages).
 */
export function validateEnv(source: Record<string, unknown> = process.env): ValidateEnvResult {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) {
    return {
      success: true,
      env: {
        controlPlaneWsUrl: parsed.data.CONTROL_PLANE_WS_URL,
        controlPlaneTerminalWsUrl:
          parsed.data.CONTROL_PLANE_TERMINAL_WS_URL ??
          deriveTerminalWsUrl(parsed.data.CONTROL_PLANE_WS_URL),
        controlPlaneDesktopWsUrl:
          parsed.data.CONTROL_PLANE_DESKTOP_WS_URL ??
          deriveDesktopWsUrl(parsed.data.CONTROL_PLANE_WS_URL),
        vncTarget: parsed.data.DECKHAND_VNC_TARGET,
        remoteDesktopType: parsed.data.DECKHAND_REMOTE_DESKTOP_TYPE,
        agentToken: parsed.data.DECKHAND_AGENT_TOKEN,
        hostId: parsed.data.DECKHAND_HOST_ID,
        logLevel: parsed.data.AGENT_LOG_LEVEL,
        workspaceRoot: parsed.data.AGENT_WORKSPACE_ROOT,
        codingAgentCmd: parsed.data.AGENT_CODING_AGENT_CMD,
        skipPermissionsFlag: parsed.data.AGENT_SKIP_PERMISSIONS_FLAG,
        runtimeDir: parsed.data.AGENT_RUNTIME_DIR,
        hookSocketPath:
          parsed.data.AGENT_HOOK_SOCKET_PATH ?? join(parsed.data.AGENT_RUNTIME_DIR, 'hooks.sock'),
        hookBridgeCommand: parsed.data.AGENT_HOOK_BRIDGE_CMD,
        approvalNoConsumerMs: parsed.data.AGENT_APPROVAL_NO_CONSUMER_MS,
        approvalClaimTimeoutMs: parsed.data.AGENT_APPROVAL_CLAIM_TIMEOUT_MS,
      },
    };
  }

  const lines = parsed.error.issues.map((issue) => {
    const name = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `  - ${name}: ${issue.message}`;
  });
  return {
    success: false,
    message: `Invalid agent environment configuration:\n${lines.join('\n')}`,
  };
}

/**
 * Validate the environment or terminate the process. Used at boot so the Agent
 * never dials out half-configured (NFR-2). On failure it prints the naming
 * message to stderr and exits non-zero.
 */
export function loadEnvOrExit(source: Record<string, unknown> = process.env): AgentEnv {
  const result = validateEnv(source);
  if (!result.success) {
    console.error(result.message);
    process.exit(1);
  }
  return result.env;
}
