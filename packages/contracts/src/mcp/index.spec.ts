import { describe, expect, it } from 'vitest';
import { id } from '../ids.js';
import {
  MCP_TOOLS,
  MCP_TOOL_CONTRACTS,
  mcpAwaitApproval,
  mcpListSessions,
  mcpOpenDesktopStream,
  mcpReportHealth,
  mcpResolveApproval,
  mcpSpawnSession,
  mcpTerminateSession,
} from './index.js';

describe('MCP tool contracts (Story 2.1)', () => {
  it('lists reportHealth alongside the session/gate/terminal tools', () => {
    expect(MCP_TOOLS).toContain('reportHealth');
    expect(MCP_TOOLS).toContain('spawnSession');
    expect(MCP_TOOLS).toContain('terminateSession');
    expect(MCP_TOOLS).toContain('listSessions');
    expect(MCP_TOOLS).toContain('runGate');
    expect(MCP_TOOLS).toContain('openTerminalStream');
    expect(MCP_TOOLS).toContain('openDesktopStream');
    expect(MCP_TOOLS).toContain('awaitApproval');
    expect(MCP_TOOLS).toContain('resolveApproval');
    // Every listed tool has a contract, and no contract escapes the list (AC5:
    // the tool vocabulary IS the complete capability surface).
    expect(Object.keys(MCP_TOOL_CONTRACTS).sort()).toEqual([...MCP_TOOLS].sort());
  });

  it('exposes no arbitrary-command primitive (NFR-1 trust edge, AC5)', () => {
    for (const name of MCP_TOOLS) {
      expect(name).not.toMatch(/exec|shell|eval|spawn(?!Session)|command|sh\b/i);
    }
  });

  describe('reportHealth — registration + health', () => {
    it('accepts an empty args object and an optional ISO `at`', () => {
      expect(mcpReportHealth.args.parse({})).toEqual({});
      const at = '2026-06-07T12:00:00.000Z';
      expect(mcpReportHealth.args.parse({ at })).toEqual({ at });
      expect(mcpReportHealth.args.safeParse({ at: 'not-a-date' }).success).toBe(false);
    });

    it('validates a well-formed result and brands the hostId', () => {
      const result = {
        hostId: id.host.generate(),
        agentVersion: '0.0.0',
        reachability: 'reachable' as const,
        uptimeSec: 12,
      };
      expect(mcpReportHealth.result.parse(result)).toEqual(result);
    });

    it('rejects a result whose hostId is not a host_ ULID', () => {
      const result = {
        hostId: id.session.generate(),
        agentVersion: '0.0.0',
        reachability: 'reachable' as const,
        uptimeSec: 1,
      };
      expect(mcpReportHealth.result.safeParse(result).success).toBe(false);
    });

    it('rejects an unknown reachability and a negative uptime', () => {
      const base = { hostId: id.host.generate(), agentVersion: '1', uptimeSec: 1 };
      expect(mcpReportHealth.result.safeParse({ ...base, reachability: 'flaky' }).success).toBe(false);
      expect(
        mcpReportHealth.result.safeParse({ ...base, reachability: 'reachable', uptimeSec: -1 }).success,
      ).toBe(false);
    });
  });

  describe('spawnSession — Control-Plane-minted id, dumb-executor args (Story 2.2)', () => {
    it('accepts a CP-supplied ses_ id + prj_ id + mode', () => {
      expect(
        mcpSpawnSession.args.safeParse({
          sessionId: id.session.generate(),
          projectId: id.project.generate(),
          mode: 'normal',
        }).success,
      ).toBe(true);
      expect(
        mcpSpawnSession.args.safeParse({
          sessionId: id.session.generate(),
          projectId: id.project.generate(),
          mode: 'unattended',
        }).success,
      ).toBe(true);
    });

    it('brands the ids so a wrong-domain id is rejected', () => {
      expect(
        mcpSpawnSession.args.safeParse({
          sessionId: id.host.generate(),
          projectId: id.project.generate(),
          mode: 'normal',
        }).success,
      ).toBe(false);
      expect(
        mcpSpawnSession.args.safeParse({
          sessionId: id.session.generate(),
          projectId: id.host.generate(),
          mode: 'normal',
        }).success,
      ).toBe(false);
    });

    it('rejects an unknown mode', () => {
      expect(
        mcpSpawnSession.args.safeParse({
          sessionId: id.session.generate(),
          projectId: id.project.generate(),
          mode: 'turbo',
        }).success,
      ).toBe(false);
    });

    it('result reports the OS pid + ISO startedAt (NFR-6 observability)', () => {
      const result = { pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' };
      expect(mcpSpawnSession.result.parse(result)).toEqual(result);
      expect(mcpSpawnSession.result.safeParse({ pid: -1, startedAt: result.startedAt }).success).toBe(
        false,
      );
      expect(mcpSpawnSession.result.safeParse({ pid: 1, startedAt: 'nope' }).success).toBe(false);
    });
  });

  describe('terminateSession — operator terminate (Story 2.3)', () => {
    it('takes a ses_ id and brands it', () => {
      expect(mcpTerminateSession.args.parse({ sessionId: id.session.generate() })).toBeTruthy();
      expect(mcpTerminateSession.args.safeParse({ sessionId: id.host.generate() }).success).toBe(false);
    });

    it('result reports an ISO exitedAt + a nullable exitCode', () => {
      expect(
        mcpTerminateSession.result.parse({ exitedAt: '2026-06-08T12:00:00.000Z', exitCode: null }),
      ).toEqual({ exitedAt: '2026-06-08T12:00:00.000Z', exitCode: null });
      expect(
        mcpTerminateSession.result.parse({ exitedAt: '2026-06-08T12:00:00.000Z', exitCode: 0 }).exitCode,
      ).toBe(0);
      expect(mcpTerminateSession.result.safeParse({ exitedAt: 'nope', exitCode: null }).success).toBe(false);
    });
  });

  describe('listSessions — reconcile probe (Story 2.3)', () => {
    it('takes empty args and returns an array of ses_ ids', () => {
      expect(mcpListSessions.args.parse({})).toEqual({});
      const ids = [id.session.generate(), id.session.generate()];
      expect(mcpListSessions.result.parse({ sessionIds: ids }).sessionIds).toEqual(ids);
      expect(mcpListSessions.result.parse({ sessionIds: [] }).sessionIds).toEqual([]);
    });

    it('rejects a non-ses_ id in the set', () => {
      expect(
        mcpListSessions.result.safeParse({ sessionIds: [id.host.generate()] }).success,
      ).toBe(false);
    });
  });

  describe('openDesktopStream — remote-desktop relay signal (Story 2.6)', () => {
    it('takes a ses_ id and returns an opaque streamId', () => {
      expect(mcpOpenDesktopStream.args.parse({ sessionId: id.session.generate() })).toBeTruthy();
      expect(mcpOpenDesktopStream.args.safeParse({ sessionId: id.host.generate() }).success).toBe(false);
      expect(mcpOpenDesktopStream.result.parse({ streamId: 'rdesk_abc' }).streamId).toBe('rdesk_abc');
    });
  });

  describe('reportHealth — remote-desktop capability declaration (Story 2.6)', () => {
    const base = {
      hostId: id.host.generate(),
      agentVersion: '0.0.0',
      reachability: 'reachable' as const,
      uptimeSec: 5,
    };
    it('accepts an absent, null, or vnc/rdp remoteDesktop capability', () => {
      expect(mcpReportHealth.result.parse(base).remoteDesktop).toBeUndefined();
      expect(mcpReportHealth.result.parse({ ...base, remoteDesktop: null }).remoteDesktop).toBeNull();
      expect(
        mcpReportHealth.result.parse({ ...base, remoteDesktop: { type: 'vnc' } }).remoteDesktop,
      ).toEqual({ type: 'vnc' });
      expect(
        mcpReportHealth.result.parse({ ...base, remoteDesktop: { type: 'rdp' } }).remoteDesktop,
      ).toEqual({ type: 'rdp' });
    });
    it('rejects an unknown remoteDesktop type', () => {
      expect(
        mcpReportHealth.result.safeParse({ ...base, remoteDesktop: { type: 'spice' } }).success,
      ).toBe(false);
    });
  });

  describe('awaitApproval — hook-gate long-poll (Story 2.5)', () => {
    it('takes a positive, bounded timeoutMs', () => {
      expect(mcpAwaitApproval.args.parse({ timeoutMs: 60_000 }).timeoutMs).toBe(60_000);
      expect(mcpAwaitApproval.args.safeParse({ timeoutMs: 0 }).success).toBe(false);
      expect(mcpAwaitApproval.args.safeParse({ timeoutMs: -1 }).success).toBe(false);
      expect(mcpAwaitApproval.args.safeParse({ timeoutMs: 120_001 }).success).toBe(false);
    });

    it('returns a pending approval or null', () => {
      const approval = {
        approvalId: id.approval.generate(),
        sessionId: id.session.generate(),
        toolName: 'Bash',
        toolSummary: 'Bash: `npm test`',
        ruleSignature: 'npm test',
        requestedAt: '2026-06-08T12:00:00.000Z',
      };
      expect(mcpAwaitApproval.result.parse({ approval }).approval).toEqual(approval);
      expect(mcpAwaitApproval.result.parse({ approval: null }).approval).toBeNull();
    });

    it('rejects a pending approval whose id is not an apr_ ULID', () => {
      const approval = {
        approvalId: id.session.generate(),
        sessionId: id.session.generate(),
        toolName: 'Bash',
        toolSummary: 'x',
        ruleSignature: 'x',
        requestedAt: '2026-06-08T12:00:00.000Z',
      };
      expect(mcpAwaitApproval.result.safeParse({ approval }).success).toBe(false);
    });
  });

  describe('resolveApproval — decision delivery (Story 2.5)', () => {
    it('takes an apr_ id + approve/deny + optional reason', () => {
      const base = { approvalId: id.approval.generate(), decision: 'approve' as const };
      expect(mcpResolveApproval.args.parse(base).decision).toBe('approve');
      expect(mcpResolveApproval.args.parse({ ...base, decision: 'deny', reason: 'nope' }).reason).toBe('nope');
      expect(mcpResolveApproval.args.safeParse({ ...base, decision: 'maybe' }).success).toBe(false);
      expect(mcpResolveApproval.args.safeParse({ approvalId: id.session.generate(), decision: 'approve' }).success).toBe(false);
    });

    it('result reports whether the decision applied (idempotent)', () => {
      expect(mcpResolveApproval.result.parse({ applied: true }).applied).toBe(true);
      expect(mcpResolveApproval.result.parse({ applied: false }).applied).toBe(false);
    });
  });
});
