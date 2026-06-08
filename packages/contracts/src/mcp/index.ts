// Control-Plane -> Per-Host Agent MCP tool/method contracts (AR-1, AR-7).
// Story 2.1 makes these REAL: the Agent runs the MCP server and registers these
// tools; the Control Plane runs the MCP client and is structurally unable to act
// on the VM except by calling a tool named here (NFR-1 trust edge, AC5). Tool
// names are verb-first camelCase. `reportHealth` is implemented live in 2.1; the
// session/gate/terminal tools stay registered-but-stubbed until their stories.
import { z } from 'zod';
import { hostIdSchema, projectIdSchema, sessionIdSchema } from '../ids.js';
import { hostReachabilitySchema, sessionModeSchema } from '../api/index.js';

export const MCP_TOOLS = [
  'reportHealth',
  'spawnSession',
  'terminateSession',
  'listSessions',
  'runGate',
  'openTerminalStream',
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

export const MCP_TOOL_CONTRACTS = {
  reportHealth: mcpReportHealth,
  spawnSession: mcpSpawnSession,
  terminateSession: mcpTerminateSession,
  listSessions: mcpListSessions,
  runGate: mcpRunGate,
  openTerminalStream: mcpOpenTerminalStream,
} as const;
