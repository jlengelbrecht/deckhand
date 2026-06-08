import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type HostReachability,
  mcpListSessions,
  mcpOpenTerminalStream,
  mcpReportHealth,
  mcpRunGate,
  mcpSpawnSession,
  mcpTerminateSession,
} from '@deckhand/contracts';
import { z } from 'zod';
import { defaultSessionSpawner, type SessionSpawner } from './session-spawner.js';

/** This Agent build's version — reported during registration (AC4). */
export const AGENT_VERSION = '0.0.0';

export type ReportHealthResult = z.infer<typeof mcpReportHealth.result>;

export interface AgentMcpOptions {
  hostId: string;
  agentVersion?: string;
  /** Injectable for tests; defaults to `process.uptime()`. */
  uptimeSec?: () => number;
  /** The session executor (FR-5; Story 2.2). Defaults to one built from env. */
  spawner?: SessionSpawner;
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

/**
 * Run the `spawnSession` tool (FR-5, AC1; Story 2.2) and shape the MCP result. A
 * successful spawn returns the contract result as `structuredContent`; a failure
 * (bad args, command-not-found, duplicate id) returns a typed `isError` result so
 * the Control Plane marks the session row `failed` rather than crashing the Agent.
 * Pure over the injected spawner so it is unit-testable without an MCP client.
 */
export function runSpawnSession(spawner: SessionSpawner, args: z.infer<typeof mcpSpawnSession.args>) {
  try {
    const result = spawner.spawn(args);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (err) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: `spawnSession failed: ${(err as Error).message}` }],
    };
  }
}

/**
 * Run the `terminateSession` tool (FR-6, AC4; Story 2.3). Signals the tracked
 * child and shapes the contract result; an unknown/already-gone session surfaces
 * as a typed `isError` result so the Control Plane can map it cleanly rather than
 * crashing the Agent. Pure over the injected spawner.
 */
export function runTerminateSession(spawner: SessionSpawner, args: z.infer<typeof mcpTerminateSession.args>) {
  try {
    const result = spawner.terminate(args.sessionId);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (err) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: `terminateSession failed: ${(err as Error).message}` }],
    };
  }
}

/** Run the `listSessions` reconcile probe (AC2; Story 2.3) — the live tracked ids. */
export function runListSessions(spawner: SessionSpawner) {
  const result = { sessionIds: spawner.liveSessionIds() };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result,
  };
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
  const spawner = opts.spawner ?? defaultSessionSpawner();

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

  // spawnSession is LIVE in 2.2: the Control Plane (MCP client) calls it with the
  // id it already minted + persisted; the Agent starts the process and reports the
  // pid + start time. A spawn failure surfaces as a typed MCP error result so the
  // Control Plane marks the session row `failed`.
  server.registerTool(
    mcpSpawnSession.name,
    {
      description: mcpSpawnSession.description,
      inputSchema: mcpSpawnSession.args.shape,
      outputSchema: mcpSpawnSession.result.shape,
    },
    (args) => runSpawnSession(spawner, args),
  );

  // terminateSession + listSessions are LIVE in 2.3: the Control Plane commands a
  // terminate and polls the live-session set to reconcile naturally-exited
  // sessions. Both ride the same dumb-executor spawner.
  server.registerTool(
    mcpTerminateSession.name,
    {
      description: mcpTerminateSession.description,
      inputSchema: mcpTerminateSession.args.shape,
      outputSchema: mcpTerminateSession.result.shape,
    },
    (args) => runTerminateSession(spawner, args),
  );

  server.registerTool(
    mcpListSessions.name,
    {
      description: mcpListSessions.description,
      inputSchema: mcpListSessions.args.shape,
      outputSchema: mcpListSessions.result.shape,
    },
    () => runListSessions(spawner),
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
