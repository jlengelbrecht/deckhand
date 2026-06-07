// Control-Plane -> Per-Host Agent MCP tool/method contracts (AR-1, AR-7).
// Story 1.1 ships TYPE STUBS ONLY — no running MCP server (that is Epic 2 /
// Story 2.1). The Agent is the MCP server; the Control Plane is the client.
// Tool names are verb-first camelCase.
import { z } from 'zod';

export const MCP_TOOLS = ['spawnSession', 'runGate', 'openTerminalStream'] as const;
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

export const mcpSpawnSession = {
  name: 'spawnSession',
  description: 'Spawn a Coding-Agent session on the registered host.',
  args: z.object({
    projectId: z.string(),
    mode: z.enum(['normal', 'unattended']),
  }),
  result: z.object({ sessionId: z.string() }),
} satisfies McpTool;

export const mcpRunGate = {
  name: 'runGate',
  description: 'Run a validation gate outside the agent-writable surface.',
  args: z.object({ sessionId: z.string(), gate: z.string() }),
  result: z.object({ passed: z.boolean(), output: z.string() }),
} satisfies McpTool;

export const mcpOpenTerminalStream = {
  name: 'openTerminalStream',
  description: 'Open a bidirectional PTY stream for the web terminal.',
  args: z.object({ sessionId: z.string() }),
  result: z.object({ streamId: z.string() }),
} satisfies McpTool;

export const MCP_TOOL_CONTRACTS = {
  spawnSession: mcpSpawnSession,
  runGate: mcpRunGate,
  openTerminalStream: mcpOpenTerminalStream,
} as const;
