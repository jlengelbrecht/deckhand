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

export const mcpRunGate = {
  name: 'runGate',
  description: 'Run a validation gate outside the agent-writable surface.',
  args: z.object({ sessionId: sessionIdSchema, gate: z.string() }),
  result: z.object({ passed: z.boolean(), output: z.string() }),
} satisfies McpTool;

export const mcpOpenTerminalStream = {
  name: 'openTerminalStream',
  description: 'Open a bidirectional PTY stream for the web terminal.',
  args: z.object({ sessionId: sessionIdSchema }),
  result: z.object({ streamId: z.string() }),
} satisfies McpTool;

export const MCP_TOOL_CONTRACTS = {
  reportHealth: mcpReportHealth,
  spawnSession: mcpSpawnSession,
  runGate: mcpRunGate,
  openTerminalStream: mcpOpenTerminalStream,
} as const;
