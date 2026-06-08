import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type HostReachability,
  mcpOpenTerminalStream,
  mcpReportHealth,
  mcpRunGate,
  mcpSpawnSession,
} from '@deckhand/contracts';
import { z } from 'zod';

/** This Agent build's version — reported during registration (AC4). */
export const AGENT_VERSION = '0.0.0';

export type ReportHealthResult = z.infer<typeof mcpReportHealth.result>;

export interface AgentMcpOptions {
  hostId: string;
  agentVersion?: string;
  /** Injectable for tests; defaults to `process.uptime()`. */
  uptimeSec?: () => number;
}

/**
 * Build the registration/health report (FR-4, AC4). Pure + typed against the
 * `reportHealth` contract so the shape is guaranteed at the source. The Agent
 * always reports itself `reachable`; the Control Plane is the authority that
 * records reachability in the registry.
 */
export function buildHealthReport(hostId: string, agentVersion: string, uptimeSec: number): ReportHealthResult {
  const reachability: HostReachability = 'reachable';
  // Validate + brand at the boundary — a contract violation (e.g. a non-host_ id)
  // fails loudly here, not on the wire.
  return mcpReportHealth.result.parse({
    hostId,
    agentVersion,
    reachability,
    uptimeSec: Math.max(0, Math.floor(uptimeSec)),
  });
}

/** Typed "registered but not yet implemented" result for the inert tools. */
function notImplemented(tool: string, sinceStory: string) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `Tool "${tool}" is not implemented until Story ${sinceStory}. The Per-Host Agent registers it so the mediation surface is complete, but it performs no action in Story 2.1.`,
      },
    ],
  };
}

/**
 * Construct the Agent's MCP `Server` (AR-7, AC5). The Agent SERVES the typed
 * tools from `packages/contracts/mcp`; the Control Plane CLIENT calls them. This
 * is the entire capability surface of the VM — there is no arbitrary-command
 * path (NFR-1 trust edge). `reportHealth` is live; `spawnSession`/`runGate`/
 * `openTerminalStream` are registered-but-inert until their stories (2.2+), so a
 * caller sees the full contract today but the actions stay dark.
 */
export function buildAgentMcpServer(opts: AgentMcpOptions): McpServer {
  const agentVersion = opts.agentVersion ?? AGENT_VERSION;
  const uptime = opts.uptimeSec ?? (() => process.uptime());

  const server = new McpServer({ name: 'deckhand-agent', version: agentVersion });

  server.registerTool(
    mcpReportHealth.name,
    {
      description: mcpReportHealth.description,
      inputSchema: mcpReportHealth.args.shape,
      outputSchema: mcpReportHealth.result.shape,
    },
    () => {
      const report = buildHealthReport(opts.hostId, agentVersion, uptime());
      return {
        content: [{ type: 'text', text: JSON.stringify(report) }],
        structuredContent: report,
      };
    },
  );

  server.registerTool(
    mcpSpawnSession.name,
    { description: mcpSpawnSession.description, inputSchema: mcpSpawnSession.args.shape },
    () => notImplemented(mcpSpawnSession.name, '2.2'),
  );

  server.registerTool(
    mcpRunGate.name,
    { description: mcpRunGate.description, inputSchema: mcpRunGate.args.shape },
    () => notImplemented(mcpRunGate.name, '2.5'),
  );

  server.registerTool(
    mcpOpenTerminalStream.name,
    { description: mcpOpenTerminalStream.description, inputSchema: mcpOpenTerminalStream.args.shape },
    () => notImplemented(mcpOpenTerminalStream.name, '2.4'),
  );

  return server;
}
