import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import {
  id,
  mcpListSessions,
  mcpOpenTerminalStream,
  mcpReportHealth,
  mcpSpawnSession,
  mcpTerminateSession,
} from '@deckhand/contracts';
import {
  AGENT_VERSION,
  buildAgentMcpServer,
  buildHealthReport,
  runAwaitApproval,
  runListSessions,
  runOpenDesktopStream,
  runOpenTerminalStream,
  runResolveApproval,
  runSpawnSession,
  runTerminateSession,
} from './mcp-server.js';
import { SessionSpawner, type KillFn, type PtySpawnFn } from './session-spawner.js';
import { ApprovalServer } from './hooks/approval-server.js';
import type { TerminalSocket, TerminalTransportDeps } from './pty.js';

/** A minimal fake `IPty` for the spawner — only what these handlers exercise. */
function fakePty(pid = 4242): IPty {
  return {
    pid,
    onData: () => ({ dispose: vi.fn() }),
    onExit: () => ({ dispose: vi.fn() }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
  } as unknown as IPty;
}

describe('agent MCP server (Story 2.1)', () => {
  const hostId = id.host.generate();

  it('buildHealthReport returns a value matching the reportHealth contract', () => {
    const report = buildHealthReport(hostId, AGENT_VERSION, 42.9);
    expect(() => mcpReportHealth.result.parse(report)).not.toThrow();
    expect(report).toEqual({
      hostId,
      agentVersion: AGENT_VERSION,
      reachability: 'reachable',
      uptimeSec: 42, // floored
      remoteDesktop: null, // no capability advertised by default
    });
  });

  it('buildHealthReport advertises the remote-desktop capability when configured (Story 2.6)', () => {
    const report = buildHealthReport(hostId, AGENT_VERSION, 1, 'vnc');
    expect(() => mcpReportHealth.result.parse(report)).not.toThrow();
    expect(report.remoteDesktop).toEqual({ type: 'vnc' });
  });

  it('clamps a negative/zero uptime to a non-negative integer', () => {
    expect(buildHealthReport(hostId, AGENT_VERSION, -5).uptimeSec).toBe(0);
  });

  it('constructs a server registering the full contract surface (mediation, AC5)', () => {
    // Builds without throwing — reportHealth/spawnSession/terminateSession/
    // listSessions/openTerminalStream live, runGate still inert.
    const server = buildAgentMcpServer({ hostId, uptimeSec: () => 1 });
    expect(server).toBeDefined();
  });

  const makeSpawner = (overrides: Record<string, unknown> = {}) =>
    new SessionSpawner({
      workspaceRoot: '/work',
      codingAgentCmd: 'claude',
      skipPermissionsFlag: '--dangerously-skip-permissions',
      runtimeDir: '/run',
      hookSocketPath: '/run/hooks.sock',
      hookBridgeCommand: 'node /agent/hook-bridge.js',
      spawn: vi.fn(() => fakePty()) as unknown as PtySpawnFn,
      mkdir: vi.fn(),
      writeSettings: vi.fn(),
      now: () => new Date('2026-06-07T12:00:00.000Z'),
      ...overrides,
    });

  describe('runSpawnSession (Story 2.2)', () => {
    it('returns the spawnSession contract result via the injected spawner', () => {
      const spawner = makeSpawner();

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
      const spawner = makeSpawner({
        spawn: vi.fn(() => {
          throw new Error('ENOENT');
        }) as unknown as PtySpawnFn,
      });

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
    const makeKillSpawner = (kill: KillFn) => makeSpawner({ kill });

    it('terminate returns the contract result via the injected spawner', () => {
      const sessionId = id.session.generate();
      const spawner = makeKillSpawner(vi.fn());
      spawner.spawn({ sessionId, projectId: id.project.generate(), mode: 'normal' });

      const out = runTerminateSession(spawner, { sessionId });

      expect('isError' in out).toBe(false);
      expect(() => mcpTerminateSession.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ exitedAt: '2026-06-07T12:00:00.000Z', exitCode: null });
    });

    it('terminate surfaces an unknown session as a typed isError result', () => {
      const spawner = makeKillSpawner(vi.fn());
      const out = runTerminateSession(spawner, { sessionId: id.session.generate() });
      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/terminateSession failed/);
    });

    it('listSessions returns the tracked ids in the contract shape', () => {
      const sessionId = id.session.generate();
      const spawner = makeSpawner();
      spawner.spawn({ sessionId, projectId: id.project.generate(), mode: 'normal' });

      const out = runListSessions(spawner);

      expect(() => mcpListSessions.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ sessionIds: [sessionId] });
    });
  });

  describe('runOpenTerminalStream (Story 2.4)', () => {
    /** A fake dial-back socket that never opens (we only assert the streamId return). */
    function fakeTransport(): TerminalTransportDeps {
      const socket = {
        on: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
      } as unknown as TerminalSocket;
      return {
        terminalWsUrl: 'wss://cp.example/api/v1/agents/terminal',
        token: 'dk_token',
        createSocket: () => socket,
        randomId: () => 'fixed-id',
      };
    }

    it('returns { streamId } via the contract for a running session', () => {
      const sessionId = id.session.generate();
      const spawner = makeSpawner();
      spawner.spawn({ sessionId, projectId: id.project.generate(), mode: 'normal' });

      const out = runOpenTerminalStream(spawner, fakeTransport(), { sessionId });

      expect('isError' in out).toBe(false);
      expect(() => mcpOpenTerminalStream.result.parse(out.structuredContent)).not.toThrow();
      expect(out.structuredContent).toEqual({ streamId: 'term_fixed-id' });
    });

    it('surfaces a not-running session as a typed isError result', () => {
      const spawner = makeSpawner();
      const out = runOpenTerminalStream(spawner, fakeTransport(), {
        sessionId: id.session.generate(),
      });
      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/openTerminalStream failed/);
    });

    it('errors cleanly when no terminal transport is configured', () => {
      const spawner = makeSpawner();
      const out = runOpenTerminalStream(spawner, undefined, { sessionId: id.session.generate() });
      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/not configured/);
    });
  });

  describe('runOpenDesktopStream (Story 2.6)', () => {
    function fakeDesktopTransport() {
      const socket = { on: vi.fn(), send: vi.fn(), close: vi.fn() };
      const vnc = { on: vi.fn(), write: vi.fn(), destroy: vi.fn() };
      return {
        desktopWsUrl: 'wss://cp.example/api/v1/agents/remote-desktop',
        token: 'dk_token',
        vncTarget: '127.0.0.1:5900',
        createSocket: () => socket as never,
        createVncSocket: () => vnc as never,
        randomId: () => 'fixed-id',
      };
    }

    it('returns { streamId } via the contract (no spawner/session dependency)', () => {
      const out = runOpenDesktopStream(fakeDesktopTransport(), { sessionId: id.session.generate() });
      expect('isError' in out).toBe(false);
      expect(out.structuredContent).toEqual({ streamId: 'rdesk_fixed-id' });
    });

    it('errors cleanly when no desktop transport is configured (host has no remote desktop)', () => {
      const out = runOpenDesktopStream(undefined, { sessionId: id.session.generate() });
      expect(out.isError).toBe(true);
      expect(out.content[0]?.text).toMatch(/remote desktop not configured/);
    });
  });

  describe('awaitApproval / resolveApproval (Story 2.5)', () => {
    const makeApprovals = () => new ApprovalServer({ verifySession: () => true, noConsumerMs: 60_000 });

    it('awaitApproval returns the next pending and resolveApproval settles it', async () => {
      const approvals = makeApprovals();
      const sessionId = id.session.generate();
      const decision = approvals.requestApproval({
        deckhandSessionId: sessionId,
        nonce: 'n',
        toolName: 'Bash',
        toolInput: { command: 'npm test' },
      });

      const awaited = await runAwaitApproval(approvals, { timeoutMs: 1_000 });
      expect('isError' in awaited).toBe(false);
      const approval = awaited.structuredContent!.approval!;
      expect(approval.toolName).toBe('Bash');
      expect(approval.toolSummary).toBe('Bash: `npm test`');

      const resolved = runResolveApproval(approvals, { approvalId: approval.approvalId, decision: 'approve' });
      expect(resolved.structuredContent).toEqual({ applied: true });
      await expect(decision).resolves.toEqual({ decision: 'approve', reason: undefined });
    });

    it('awaitApproval returns { approval: null } on timeout', async () => {
      const approvals = makeApprovals();
      const out = await runAwaitApproval(approvals, { timeoutMs: 1 });
      expect(out.structuredContent).toEqual({ approval: null });
    });

    it('resolveApproval is idempotent for an unknown id', () => {
      const approvals = makeApprovals();
      expect(runResolveApproval(approvals, { approvalId: id.approval.generate(), decision: 'deny' }).structuredContent).toEqual({
        applied: false,
      });
    });

    it('both error cleanly when no approval server is configured', async () => {
      const a = await runAwaitApproval(undefined, { timeoutMs: 1 });
      expect(a.isError).toBe(true);
      const r = runResolveApproval(undefined, { approvalId: id.approval.generate(), decision: 'approve' });
      expect(r.isError).toBe(true);
    });
  });
});
