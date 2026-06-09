// Control-Plane -> Per-Host Agent MCP tool/method contracts (AR-1, AR-7).
// Story 2.1 makes these REAL: the Agent runs the MCP server and registers these
// tools; the Control Plane runs the MCP client and is structurally unable to act
// on the VM except by calling a tool named here (NFR-1 trust edge, AC5). Tool
// names are verb-first camelCase. `reportHealth` is implemented live in 2.1; the
// session/gate/terminal tools stay registered-but-stubbed until their stories.
import { z } from 'zod';
import { approvalIdSchema, hostIdSchema, projectIdSchema, sessionIdSchema } from '../ids.js';
import {
  APPROVAL_REASON_MAX,
  APPROVAL_RULE_SIGNATURE_MAX,
  APPROVAL_TOOL_NAME_MAX,
  APPROVAL_TOOL_SUMMARY_MAX,
  hostReachabilitySchema,
  remoteDesktopTypeSchema,
  sessionModeSchema,
} from '../api/index.js';

export const MCP_TOOLS = [
  'reportHealth',
  'spawnSession',
  'terminateSession',
  'listSessions',
  'runGate',
  'openTerminalStream',
  'openDesktopStream',
  'awaitApproval',
  'resolveApproval',
] as const;
export type McpToolName = (typeof MCP_TOOLS)[number];

/** Typed contract for a single MCP tool: validated args -> validated result. */
export interface McpTool<
  TArgs extends z.ZodTypeAny = z.ZodTypeAny,
  TResult extends z.ZodTypeAny = z.ZodTypeAny,
> {
  readonly name: McpToolName;
  readonly description: string;
  readonly args: TArgs;
  readonly result: TResult;
}

/**
 * Registration + health (FR-4, AC4). The Control Plane calls this immediately
 * after the MCP `initialize` handshake; the Agent's reply IS its registration —
 * it declares the `hostId` it claims to be (validated against the token owner,
 * AC3) and its version, and reports liveness. Periodic re-calls bump the host's
 * `lastSeenAt` in the registry. Args carry an optional client timestamp only —
 * the Agent never trusts the Control Plane for capability here.
 *
 * The reply also DECLARES the host's remote-desktop capability (FR-8; Story 2.6):
 * the Agent is the source of truth (it reads its own VNC/RDP env config), so it
 * advertises `{ remoteDesktop: { type } }` here and the Control Plane mirrors it
 * onto the host row. `null` ⇒ no remote desktop on this host (terminal-only).
 */
export const mcpReportHealth = {
  name: 'reportHealth',
  description: 'Register the Agent and report host health/reachability.',
  args: z.object({ at: z.iso.datetime().optional() }),
  result: z.object({
    hostId: hostIdSchema,
    agentVersion: z.string(),
    reachability: hostReachabilitySchema,
    uptimeSec: z.number().nonnegative(),
    // Remote-desktop capability advertised by the Agent (Story 2.6). Optional for
    // backward compatibility with pre-2.6 agents (treated as `null`/absent).
    remoteDesktop: z.object({ type: remoteDesktopTypeSchema }).nullable().optional(),
  }),
} satisfies McpTool;

/**
 * Spawn a Coding-Agent session (FR-5, AC1; Story 2.2). The Control Plane is the
 * source of truth: it mints the `ses_` id, persists the Session row, enforces the
 * per-project cap, and the unattended/reachability gates BEFORE calling this — so
 * the Agent receives `sessionId` rather than minting one, and is a dumb executor
 * ("start a coding agent for this id, in this project's workdir, in this mode").
 * The result reports the OS pid + start time for observability (NFR-6); the Agent
 * keys its own process map by `sessionId` (terminate/attach in 2.3/2.4).
 */
export const mcpSpawnSession = {
  name: 'spawnSession',
  description: 'Spawn a Coding-Agent session on the registered host.',
  args: z.object({
    sessionId: sessionIdSchema,
    projectId: projectIdSchema,
    mode: sessionModeSchema,
  }),
  result: z.object({
    pid: z.number().int().nonnegative(),
    startedAt: z.iso.datetime(),
  }),
} satisfies McpTool;

/**
 * Terminate a Coding-Agent session (FR-6, AC4; Story 2.3). The Control Plane
 * commands the host's Agent to stop the process it tracks for `sessionId`; the
 * Agent reports when it exited. `exitCode` is `null` for a signal-killed process
 * (SIGTERM is async — the Control Plane only needs the request acknowledged + a
 * timestamp to record the `terminated` transition). The executor side is the
 * spawner's `terminate` method.
 */
export const mcpTerminateSession = {
  name: 'terminateSession',
  description: 'Terminate a Coding-Agent session by id.',
  args: z.object({ sessionId: sessionIdSchema }),
  result: z.object({ exitedAt: z.iso.datetime(), exitCode: z.number().int().nullable() }),
} satisfies McpTool;

/**
 * List the sessions the Agent is still tracking (FR-6/NFR-5, AC2; Story 2.3).
 * The Control Plane calls this to reconcile finished sessions: any DB-active
 * session for the host whose id is NOT in the returned set has ended and is
 * marked `exited`. This keeps the Control Plane the MCP *client* (no agent→CP
 * push / role inversion) — a naturally-exited session is detected by polling on
 * the existing health cadence.
 */
export const mcpListSessions = {
  name: 'listSessions',
  description: 'List the session ids the Agent is currently tracking.',
  args: z.object({}),
  result: z.object({ sessionIds: z.array(sessionIdSchema) }),
} satisfies McpTool;

export const mcpRunGate = {
  name: 'runGate',
  description: 'Run a validation gate outside the agent-writable surface.',
  args: z.object({ sessionId: sessionIdSchema, gate: z.string() }),
  result: z.object({ passed: z.boolean(), output: z.string() }),
} satisfies McpTool;

/**
 * Open a bidirectional PTY stream for the web terminal (FR-7, AR-7; LIVE in
 * Story 2.4). The byte stream does NOT ride this MCP channel (the MCP transport
 * validates every frame as JSON-RPC) — `openTerminalStream` is only the typed
 * SIGNAL. The Control Plane (MCP client) calls it; the Agent attaches a
 * `node-pty` PTY to `sessionId`, mints an opaque `streamId`, and DIALS A SECOND
 * OUTBOUND raw WebSocket back to the Control Plane's terminal-ingest path
 * carrying that `streamId` (the VM still opens no inbound port — AC2). The
 * Control Plane's `modules/terminal` relay pairs the operator's browser socket
 * with the Agent's dial-back by `streamId` and pumps opaque bytes both ways.
 * The result resolves once the dial-back is in flight; the CP pairs by id.
 */
export const mcpOpenTerminalStream = {
  name: 'openTerminalStream',
  description: 'Open a bidirectional PTY stream for the web terminal.',
  args: z.object({ sessionId: sessionIdSchema }),
  result: z.object({ streamId: z.string() }),
} satisfies McpTool;

/**
 * Open a remote-desktop (noVNC) stream for the desktop pane (FR-8, AR-12; LIVE in
 * Story 2.6). The exact analogue of {@link mcpOpenTerminalStream}, but the bytes
 * are a raw RFB (VNC) stream rather than PTY output. The Control Plane (MCP
 * client) calls it for an OWNED, attachable session on a remote-desktop-capable
 * host; the Agent opens a TCP socket to its LOCAL VNC server, mints an opaque
 * `streamId`, and DIALS A SECOND OUTBOUND raw WebSocket back to the Control
 * Plane's desktop-ingest path carrying that `streamId` (the VM still opens no
 * inbound port — AC2). The Control Plane's `modules/remote-desktop` relay pairs
 * the operator's browser socket with the Agent's dial-back by `streamId` and
 * pumps opaque RFB bytes both ways — pure binary passthrough, no control frames
 * (RFB is self-framing). The byte stream never rides this MCP channel.
 */
export const mcpOpenDesktopStream = {
  name: 'openDesktopStream',
  description: 'Open a bidirectional noVNC stream for the remote-desktop pane.',
  args: z.object({ sessionId: sessionIdSchema }),
  result: z.object({ streamId: z.string() }),
} satisfies McpTool;

/**
 * A hook-gate approval pending on the Agent (FR-13 / AR-17; Story 2.5). The
 * session's Coding-Agent fired a `PreToolUse` hook for a gated tool call; the
 * bundled hook-bridge is blocked on the Agent's Unix socket awaiting a decision.
 * `toolSummary` is a human one-liner (e.g. `` Bash: `npm test` ``); the Control
 * Plane shows it inline in the terminal (UX-DR6).
 */
export const pendingApprovalSchema = z.object({
  approvalId: approvalIdSchema,
  sessionId: sessionIdSchema,
  toolName: z.string().max(APPROVAL_TOOL_NAME_MAX),
  toolSummary: z.string().max(APPROVAL_TOOL_SUMMARY_MAX),
  // The canonical always-allow match key, computed Agent-side (it knows tool
  // internals) and echoed so the Control Plane can evaluate/record rules without
  // knowing tool shapes (AR-24). NOT surfaced to the browser.
  ruleSignature: z.string().max(APPROVAL_RULE_SIGNATURE_MAX),
  requestedAt: z.iso.datetime(),
});
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/**
 * Long-poll for the next pending hook-gate approval (FR-13 / AR-17; Story 2.5).
 * This is the concrete callback mechanism the architecture deferred to the
 * co-pilot story: the Control Plane (MCP client — NO role inversion) keeps
 * exactly ONE outstanding `awaitApproval` per connected host and re-issues it on
 * return. The Agent blocks the response until its hook-bridge registers a gated
 * call, or returns `{ approval: null }` after `timeoutMs`. Control belongs on the
 * MCP edge (architecture.md:604-605), not a raw-WS dial-back (passthrough-only).
 */
export const mcpAwaitApproval = {
  name: 'awaitApproval',
  description: 'Long-poll for the next pending hook-gate approval on this host.',
  args: z.object({ timeoutMs: z.number().int().positive().max(120_000) }),
  result: z.object({ approval: pendingApprovalSchema.nullable() }),
} satisfies McpTool;

/**
 * Deliver an operator's decision for a pending hook-gate (FR-13 / AR-17; Story
 * 2.5). The Control Plane calls this after the operator approves/denies in the
 * browser (or on a fail-closed timeout), unblocking the Agent's hook-bridge so it
 * emits Claude Code's `permissionDecision`. Idempotent: an unknown or
 * already-resolved `approvalId` returns `{ applied: false }`.
 */
export const mcpResolveApproval = {
  name: 'resolveApproval',
  description: 'Resolve a pending hook-gate approval with an approve/deny decision.',
  args: z.object({
    approvalId: approvalIdSchema,
    decision: z.enum(['approve', 'deny']),
    reason: z.string().max(APPROVAL_REASON_MAX).optional(),
  }),
  result: z.object({ applied: z.boolean() }),
} satisfies McpTool;

export const MCP_TOOL_CONTRACTS = {
  reportHealth: mcpReportHealth,
  spawnSession: mcpSpawnSession,
  terminateSession: mcpTerminateSession,
  listSessions: mcpListSessions,
  runGate: mcpRunGate,
  openTerminalStream: mcpOpenTerminalStream,
  openDesktopStream: mcpOpenDesktopStream,
  awaitApproval: mcpAwaitApproval,
  resolveApproval: mcpResolveApproval,
} as const;
