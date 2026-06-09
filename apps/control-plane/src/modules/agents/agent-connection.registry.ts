import { Injectable, Logger } from '@nestjs/common';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  mcpAwaitApproval,
  mcpListSessions,
  mcpOpenDesktopStream,
  mcpOpenTerminalStream,
  mcpResolveApproval,
  mcpSpawnSession,
  mcpTerminateSession,
} from '@deckhand/contracts';
import type { z } from 'zod';
import { withTimeout } from '../../common/with-timeout.js';

/** A single bounded `callTool` is given this long before it counts as a failure. */
const SPAWN_TIMEOUT_MS = 30_000;
/** Terminate + the reconcile probe are quick round-trips — bound them tighter. */
const TERMINATE_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 10_000;
/** Opening a terminal stream is a quick signal — the Agent dials back async. */
const OPEN_STREAM_TIMEOUT_MS = 10_000;
/** `awaitApproval` is a long-poll — its wrapper timeout must EXCEED the tool's own
 * `timeoutMs`; this grace covers the round-trip after the Agent's poll elapses. */
const AWAIT_GRACE_MS = 5_000;
/** Delivering a decision is a quick round-trip. */
const RESOLVE_TIMEOUT_MS = 10_000;

export type SpawnSessionArgs = z.infer<typeof mcpSpawnSession.args>;
export type SpawnSessionResult = z.infer<typeof mcpSpawnSession.result>;
export type TerminateSessionResult = z.infer<typeof mcpTerminateSession.result>;
export type OpenTerminalStreamResult = z.infer<typeof mcpOpenTerminalStream.result>;
export type OpenDesktopStreamResult = z.infer<typeof mcpOpenDesktopStream.result>;
export type AwaitApprovalResult = z.infer<typeof mcpAwaitApproval.result>;
export type ResolveApprovalResult = z.infer<typeof mcpResolveApproval.result>;

/** A live, registered Agent connection (the MCP client over its outbound socket). */
export interface AgentConnection {
  client: Client;
  agentId: string;
  operatorId: string;
}

/** Raised when a command targets a host with no live Agent connection (AC3). */
export class NoLiveAgentError extends Error {
  constructor(hostId: string) {
    super(`no live agent for host ${hostId}`);
    this.name = 'NoLiveAgentError';
  }
}

/** Raised when the Agent reports it could not start the session (AC1 failure path). */
export class AgentCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentCommandError';
  }
}

/**
 * The host → live-Agent-connection map (FR-5; Story 2.2). The {@link AgentGateway}
 * publishes a connection here on successful registration and removes it on
 * teardown; SessionsService looks it up to command a host's Agent over the already
 * established outbound MCP channel. This is the ONLY way the Control Plane reaches
 * a VM — a typed `client.callTool` against the contract tool list (AC5 trust edge);
 * there is no arbitrary-command path.
 *
 * It is a singleton provider exported by {@link AgentsModule} so SessionsModule
 * shares the exact instance the gateway writes to.
 */
@Injectable()
export class AgentConnectionRegistry {
  private readonly logger = new Logger(AgentConnectionRegistry.name);
  private readonly connections = new Map<string, AgentConnection>();

  /** Publish a host's live Agent connection (called on successful registration). */
  register(hostId: string, conn: AgentConnection): void {
    this.connections.set(hostId, conn);
    this.logger.log(`agent ${conn.agentId} connection registered for host ${hostId}`);
  }

  /**
   * Remove a host's connection on teardown. **Compare-and-set on `agentId`**: a
   * stale socket closing must not evict the entry a NEWER connection already
   * published for the same host (reconnect churn).
   */
  remove(hostId: string, agentId: string): void {
    const current = this.connections.get(hostId);
    if (current && current.agentId === agentId) {
      this.connections.delete(hostId);
    }
  }

  /** The live connection for a host, or `undefined` when none is connected. */
  get(hostId: string): AgentConnection | undefined {
    return this.connections.get(hostId);
  }

  /** The host ids with a live Agent connection (drives the co-pilot await-loop; Story 2.5). */
  connectedHostIds(): string[] {
    return [...this.connections.keys()];
  }

  /**
   * Command a host's Agent to spawn a session (AC1). Looks up the live client,
   * calls the typed `spawnSession` tool bounded by a timeout, and validates the
   * result against the SSOT contract. Throws {@link NoLiveAgentError} if the host
   * has no live Agent (AC3 — the registry is authoritative for spawn) and
   * {@link AgentCommandError} if the Agent reports a failure.
   */
  async spawnSession(hostId: string, args: SpawnSessionArgs): Promise<SpawnSessionResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpSpawnSession.name, arguments: args }),
      SPAWN_TIMEOUT_MS,
      'spawnSession timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpSpawnSession.result.parse(result.structuredContent);
  }

  /**
   * Command a host's Agent to terminate a session (AC4). Same shape as
   * {@link spawnSession}: live-client lookup ({@link NoLiveAgentError} when
   * absent), bounded typed `terminateSession` call, contract-validated result,
   * {@link AgentCommandError} on an agent-reported failure (e.g. the session is
   * no longer tracked).
   */
  async terminateSession(hostId: string, sessionId: string): Promise<TerminateSessionResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpTerminateSession.name, arguments: { sessionId } }),
      TERMINATE_TIMEOUT_MS,
      'terminateSession timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpTerminateSession.result.parse(result.structuredContent);
  }

  /**
   * Ask a host's Agent which sessions it is still tracking (AC2 reconcile probe).
   * The caller diffs this against the DB-active rows to mark naturally-`exited`
   * sessions. Throws {@link NoLiveAgentError} when no Agent is connected (the
   * caller treats that as "cannot reconcile now" and skips, never throws into the
   * health-poll loop).
   */
  async listSessions(hostId: string): Promise<string[]> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpListSessions.name, arguments: {} }),
      LIST_TIMEOUT_MS,
      'listSessions timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpListSessions.result.parse(result.structuredContent).sessionIds;
  }

  /**
   * Signal a host's Agent to open a terminal PTY stream for a session (FR-7;
   * Story 2.4). Same shape as the other commands: live-client lookup
   * ({@link NoLiveAgentError} when absent), bounded typed `openTerminalStream`
   * call, contract-validated `{ streamId }`, {@link AgentCommandError} on an
   * agent-reported failure (e.g. the session is no longer tracked). The byte
   * stream does NOT ride this call — the Agent dials a separate raw socket back
   * to the terminal-ingest gateway carrying the returned `streamId`.
   */
  async openTerminalStream(hostId: string, sessionId: string): Promise<OpenTerminalStreamResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpOpenTerminalStream.name, arguments: { sessionId } }),
      OPEN_STREAM_TIMEOUT_MS,
      'openTerminalStream timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpOpenTerminalStream.result.parse(result.structuredContent);
  }

  /**
   * Signal a host's Agent to open a remote-desktop (noVNC) stream for a session
   * (FR-8, AR-12; Story 2.6). The exact analogue of {@link openTerminalStream}:
   * live-client lookup ({@link NoLiveAgentError} when absent), bounded typed
   * `openDesktopStream` call, contract-validated `{ streamId }`,
   * {@link AgentCommandError} on an agent-reported failure (e.g. the host has no
   * VNC server). The RFB byte stream does NOT ride this call — the Agent dials a
   * separate raw socket back to the desktop-ingest gateway with the `streamId`.
   */
  async openDesktopStream(hostId: string, sessionId: string): Promise<OpenDesktopStreamResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpOpenDesktopStream.name, arguments: { sessionId } }),
      OPEN_STREAM_TIMEOUT_MS,
      'openDesktopStream timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpOpenDesktopStream.result.parse(result.structuredContent);
  }

  /**
   * Long-poll a host's Agent for the next pending hook-gate approval (FR-13 /
   * AR-17; Story 2.5). The Control Plane keeps ONE outstanding per connected host
   * and re-issues on return — the concrete callback mechanism, kept on the MCP
   * edge with the CP as client (no role inversion). The wrapper timeout is the
   * tool's own `timeoutMs` PLUS a grace, since this is intentionally slow.
   * Throws {@link NoLiveAgentError} when no Agent is connected (the caller stops
   * that host's loop and restarts it on reconnect).
   */
  async awaitApproval(hostId: string, timeoutMs: number): Promise<AwaitApprovalResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({ name: mcpAwaitApproval.name, arguments: { timeoutMs } }),
      timeoutMs + AWAIT_GRACE_MS,
      'awaitApproval timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpAwaitApproval.result.parse(result.structuredContent);
  }

  /**
   * Deliver an operator's decision for a pending hook-gate (FR-13 / AR-17; Story
   * 2.5) so the Agent unblocks the waiting hook-bridge. Idempotent at the Agent —
   * an unknown/already-resolved id returns `{ applied: false }`. Throws
   * {@link NoLiveAgentError} when no Agent is connected and {@link AgentCommandError}
   * on an agent-reported failure.
   */
  async resolveApproval(
    hostId: string,
    approvalId: string,
    decision: 'approve' | 'deny',
    reason?: string,
  ): Promise<ResolveApprovalResult> {
    const conn = this.connections.get(hostId);
    if (!conn) {
      throw new NoLiveAgentError(hostId);
    }
    const result = (await withTimeout(
      conn.client.callTool({
        name: mcpResolveApproval.name,
        arguments: { approvalId, decision, ...(reason !== undefined ? { reason } : {}) },
      }),
      RESOLVE_TIMEOUT_MS,
      'resolveApproval timed out',
    )) as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

    if (result.isError) {
      const detail = result.content?.[0]?.text ?? 'agent reported an error';
      throw new AgentCommandError(detail);
    }
    return mcpResolveApproval.result.parse(result.structuredContent);
  }
}
