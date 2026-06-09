import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type HostReachability,
  mcpAwaitApproval,
  mcpListSessions,
  mcpOpenDesktopStream,
  mcpOpenTerminalStream,
  mcpReportHealth,
  mcpResolveApproval,
  mcpRunGate,
  mcpSpawnSession,
  mcpTerminateSession,
  type RemoteDesktopType,
} from '@deckhand/contracts';
import { z } from 'zod';
import { openTerminalStream, type TerminalTransportDeps } from './pty.js';
import { openDesktopStream, type DesktopTransportDeps } from './desktop.js';
import type { ApprovalServer } from './hooks/approval-server.js';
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
  /** Terminal dial-back transport (FR-7; Story 2.4). Absent → openTerminalStream errors. */
  terminal?: TerminalTransportDeps;
  /** Desktop dial-back transport (FR-8; Story 2.6). Absent → openDesktopStream errors. */
  desktop?: DesktopTransportDeps;
  /** Remote-desktop capability declared in reportHealth (FR-8; Story 2.6). Absent ⇒ none. */
  remoteDesktopType?: RemoteDesktopType | null;
  /** Hook-gate approval server (FR-13 / AR-17; Story 2.5). Absent → await/resolveApproval error. */
  approvals?: ApprovalServer;
}

/**
 * Build the registration/health report (FR-4, AC4). Pure + typed against the
 * `reportHealth` contract so the shape is guaranteed at the source. The Agent
 * always reports itself `reachable`; the Control Plane is the authority that
 * records reachability in the registry.
 */
export function buildHealthReport(
  hostId: string,
  agentVersion: string,
  uptimeSec: number,
  remoteDesktopType?: RemoteDesktopType | null,
): ReportHealthResult {
  const reachability: HostReachability = 'reachable';
  // Validate + brand at the boundary — a contract violation (e.g. a non-host_ id)
  // fails loudly here, not on the wire.
  return mcpReportHealth.result.parse({
    hostId,
    agentVersion,
    reachability,
    uptimeSec: Math.max(0, Math.floor(uptimeSec)),
    // Declare the host's remote-desktop capability so the CP can mirror it onto
    // the host row (Story 2.6). `null` when this VM has no VNC server configured.
    remoteDesktop: remoteDesktopType ? { type: remoteDesktopType } : null,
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

/**
 * Run the `openTerminalStream` tool (FR-7, AC1/AC2; LIVE in Story 2.4). Attaches
 * a PTY sink to the session and dials the outbound terminal socket via
 * {@link openTerminalStream}; returns `{ streamId }` as `structuredContent`. An
 * unknown/not-running session — or a missing terminal transport config — surfaces
 * as a typed `isError` result so the Control Plane maps it cleanly. Pure over the
 * injected spawner + transport deps.
 */
export function runOpenTerminalStream(
  spawner: SessionSpawner,
  terminal: TerminalTransportDeps | undefined,
  args: z.infer<typeof mcpOpenTerminalStream.args>,
) {
  if (!terminal) {
    return {
      isError: true as const,
      content: [
        { type: 'text' as const, text: 'openTerminalStream failed: terminal transport not configured' },
      ],
    };
  }
  try {
    const result = openTerminalStream(spawner, args.sessionId, terminal);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (err) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: `openTerminalStream failed: ${(err as Error).message}` }],
    };
  }
}

/**
 * Run the `openDesktopStream` tool (FR-8, AR-12; LIVE in Story 2.6). Dials the
 * outbound desktop socket via {@link openDesktopStream} and returns `{ streamId }`
 * as `structuredContent`. A missing desktop transport (the host has no remote
 * desktop configured) surfaces as a typed `isError` so the Control Plane maps it
 * cleanly — though its browser gateway already refuses an attach to a
 * non-capable host (AC3). Pure over the injected transport deps; no spawner.
 */
export function runOpenDesktopStream(
  desktop: DesktopTransportDeps | undefined,
  args: z.infer<typeof mcpOpenDesktopStream.args>,
) {
  if (!desktop) {
    return {
      isError: true as const,
      content: [
        { type: 'text' as const, text: 'openDesktopStream failed: remote desktop not configured' },
      ],
    };
  }
  try {
    const result = openDesktopStream(args.sessionId, desktop);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (err) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: `openDesktopStream failed: ${(err as Error).message}` }],
    };
  }
}

/**
 * Run the `awaitApproval` long-poll (FR-13 / AR-17; LIVE in Story 2.5). Returns
 * the next pending hook-gate (or `{ approval: null }` after `timeoutMs`) so the
 * Control Plane can surface it to the operator. A missing approval server
 * surfaces as a typed `isError`. Async — the response resolves when a gate
 * arrives or the poll times out. Pure over the injected server.
 */
export async function runAwaitApproval(
  approvals: ApprovalServer | undefined,
  args: z.infer<typeof mcpAwaitApproval.args>,
) {
  if (!approvals) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: 'awaitApproval failed: approval server not configured' }],
    };
  }
  const approval = await approvals.takePending(args.timeoutMs);
  const result = { approval };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

/**
 * Run the `resolveApproval` tool (FR-13 / AR-17; LIVE in Story 2.5). Delivers the
 * operator's decision so the blocked hook-bridge unblocks. Idempotent — an
 * unknown/already-resolved id returns `{ applied: false }`. A missing approval
 * server surfaces as a typed `isError`. Pure over the injected server.
 */
export function runResolveApproval(
  approvals: ApprovalServer | undefined,
  args: z.infer<typeof mcpResolveApproval.args>,
) {
  if (!approvals) {
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: 'resolveApproval failed: approval server not configured' }],
    };
  }
  const result = approvals.resolve(args.approvalId, args.decision, args.reason);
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
 * path (NFR-1 trust edge). `reportHealth`/`spawnSession`/`terminateSession`/
 * `listSessions`/`openTerminalStream`/`awaitApproval`/`resolveApproval` are live;
 * only `runGate` stays registered-but-inert until its story — `runGate` is a
 * VALIDATION gate (FR-23-25, Epic 4), DISTINCT from this story's hook gating
 * (FR-13), which is served by `awaitApproval`/`resolveApproval`.
 */
export function buildAgentMcpServer(opts: AgentMcpOptions): McpServer {
  const agentVersion = opts.agentVersion ?? AGENT_VERSION;
  const uptime = opts.uptimeSec ?? (() => process.uptime());
  const spawner = opts.spawner ?? defaultSessionSpawner();
  const terminal = opts.terminal;
  const desktop = opts.desktop;
  const remoteDesktopType = opts.remoteDesktopType ?? null;
  const approvals = opts.approvals;

  const server = new McpServer({ name: 'deckhand-agent', version: agentVersion });

  server.registerTool(
    mcpReportHealth.name,
    {
      description: mcpReportHealth.description,
      inputSchema: mcpReportHealth.args.shape,
      outputSchema: mcpReportHealth.result.shape,
    },
    () => {
      const report = buildHealthReport(opts.hostId, agentVersion, uptime(), remoteDesktopType);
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

  // runGate is a VALIDATION gate (FR-23-25, Epic 4) — NOT this story's hook gating.
  // It stays registered-but-inert until that epic; do not implement hook gating here.
  server.registerTool(
    mcpRunGate.name,
    { description: mcpRunGate.description, inputSchema: mcpRunGate.args.shape },
    () => notImplemented(mcpRunGate.name, 'Epic 4 (FR-23-25 validation gates)'),
  );

  // openTerminalStream is LIVE in 2.4: the Control Plane signals it; the Agent
  // attaches a PTY sink and dials the outbound terminal socket back to the CP
  // relay. The byte stream rides that raw socket, NOT this MCP channel.
  server.registerTool(
    mcpOpenTerminalStream.name,
    {
      description: mcpOpenTerminalStream.description,
      inputSchema: mcpOpenTerminalStream.args.shape,
      outputSchema: mcpOpenTerminalStream.result.shape,
    },
    (args) => runOpenTerminalStream(spawner, terminal, args),
  );

  // openDesktopStream is LIVE in 2.6: the Control Plane signals it for a session
  // on a remote-desktop-capable host; the Agent connects to its local VNC server
  // and dials the outbound desktop socket back to the CP relay. RFB bytes ride
  // that raw socket (pure binary passthrough), NOT this MCP channel.
  server.registerTool(
    mcpOpenDesktopStream.name,
    {
      description: mcpOpenDesktopStream.description,
      inputSchema: mcpOpenDesktopStream.args.shape,
      outputSchema: mcpOpenDesktopStream.result.shape,
    },
    (args) => runOpenDesktopStream(desktop, args),
  );

  // awaitApproval + resolveApproval are LIVE in 2.5: the Control Plane long-polls
  // for the next hook-gate (CP→Agent — no role inversion) and delivers the
  // operator's decision. The bridge↔Agent IPC is the Unix socket, off this channel.
  server.registerTool(
    mcpAwaitApproval.name,
    {
      description: mcpAwaitApproval.description,
      inputSchema: mcpAwaitApproval.args.shape,
      outputSchema: mcpAwaitApproval.result.shape,
    },
    (args) => runAwaitApproval(approvals, args),
  );

  server.registerTool(
    mcpResolveApproval.name,
    {
      description: mcpResolveApproval.description,
      inputSchema: mcpResolveApproval.args.shape,
      outputSchema: mcpResolveApproval.result.shape,
    },
    (args) => runResolveApproval(approvals, args),
  );

  return server;
}
