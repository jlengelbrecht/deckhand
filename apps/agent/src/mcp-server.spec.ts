import { describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { id, mcpListSessions, mcpReportHealth, mcpSpawnSession, mcpTerminateSession } from '@deckhand/contracts';
import {
  AGENT_VERSION,
  buildAgentMcpServer,
  buildHealthReport,
  runListSessions,
  runSpawnSession,
  runTerminateSession,
} from './mcp-server.js';
import { SessionSpawner, type KillFn, type SpawnFn } from './session-spawner.js';

describe('agent MCP server (Story 2.1)', () => {
  const hostId = id.host.generate();

  it('buildHealthReport returns a value matching the reportHealth contract', () => {
    const report = buildHealthReport(hostId, AGENT_VERSION, 42.9);
    // The shape is validated against the SSOT contract.
    expect(() => mcpReportHealth.result.parse(report)).not.toThrow();
    expect(report).toEqual({
      hostId,
      agentVersion: AGENT_VERSION,
      reachability: 'reachable',
      uptimeSec: 42, // floored
    });
  });

  it('clamps a negative/zero uptime to a non-negative integer', () => {
    expect(buildHealthReport(hostId, AGENT_VERSION, -5).uptimeSec).toBe(0);
  });

  it('constructs a server registering the full contract surface (mediation, AC5)', () => {
    // The server builds without throwing — registering reportHealth (live), the
    // now-live spawnSession, plus the still-inert runGate/openTerminalStream tools.
    const server = buildAgentMcpServer({ hostId, uptimeSec: () => 1 });
    expect(server).toBeDefined();
  });

  describe('runSpawnSession (Story 2.2)', () => {
    const makeSpawner = (spawn: SpawnFn) =>
      new SessionSpawner({
        workspaceRoot: '/work',
        codingAgentCmd: 'claude',
        skipPermissionsFlag: '--dangerously-skip-permissions',
        spawn,
        mkdir: vi.fn(),
        now: () => new Date('2026-06-07T12:00:00.000Z'),
      });

    it('returns the spawnSession contract result via the injected spawner', () => {
      const child = { pid: 4242, once: vi.fn() } as unknown as ChildProcess;
      const spawner = makeSpawner(vi.fn(() => child) as unknown as SpawnFn);

      const out = runSpawnSession(spawner, {
        sessionId: id.session.generate(),
        projectId: id.project.generate(),
        mode: 'normal',
      });

      expect('isError' in out).toBe(false);
      expect(() => mcpSpawnSession.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' });
    });

    it('surfaces a spawn failure as a typed MCP isError result (no crash)', () => {
      const child = { pid: undefined, once: vi.fn() } as unknown as ChildProcess;
      const spawner = makeSpawner(vi.fn(() => child) as unknown as SpawnFn);

      const out = runSpawnSession(spawner, {
        sessionId: id.session.generate(),
        projectId: id.project.generate(),
        mode: 'normal',
      });

      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/spawnSession failed/);
    });
  });

  describe('runTerminateSession + runListSessions (Story 2.3)', () => {
    const makeSpawner = (kill: KillFn) =>
      new SessionSpawner({
        workspaceRoot: '/work',
        codingAgentCmd: 'claude',
        skipPermissionsFlag: '--dangerously-skip-permissions',
        spawn: vi.fn(() => ({ pid: 4242, once: vi.fn() })) as unknown as SpawnFn,
        mkdir: vi.fn(),
        now: () => new Date('2026-06-07T12:00:00.000Z'),
        kill,
      });

    it('terminate returns the contract result via the injected spawner', () => {
      const sessionId = id.session.generate();
      const spawner = makeSpawner(vi.fn());
      spawner.spawn({ sessionId, projectId: id.project.generate(), mode: 'normal' });

      const out = runTerminateSession(spawner, { sessionId });

      expect('isError' in out).toBe(false);
      expect(() => mcpTerminateSession.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ exitedAt: '2026-06-07T12:00:00.000Z', exitCode: null });
    });

    it('terminate surfaces an unknown session as a typed isError result', () => {
      const spawner = makeSpawner(vi.fn());
      const out = runTerminateSession(spawner, { sessionId: id.session.generate() });
      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/terminateSession failed/);
    });

    it('listSessions returns the tracked ids in the contract shape', () => {
      const sessionId = id.session.generate();
      const spawner = makeSpawner(vi.fn());
      spawner.spawn({ sessionId, projectId: id.project.generate(), mode: 'normal' });

      const out = runListSessions(spawner);

      expect(() => mcpListSessions.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ sessionIds: [sessionId] });
    });
  });
});
