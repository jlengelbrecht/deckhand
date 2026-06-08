import { Injectable, Logger } from '@nestjs/common';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  mcpListSessions,
  mcpOpenTerminalStream,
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

export type SpawnSessionArgs = z.infer<typeof mcpSpawnSession.args>;
export type SpawnSessionResult = z.infer<typeof mcpSpawnSession.result>;
export type TerminateSessionResult = z.infer<typeof mcpTerminateSession.result>;
export type OpenTerminalStreamResult = z.infer<typeof mcpOpenTerminalStream.result>;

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
}
