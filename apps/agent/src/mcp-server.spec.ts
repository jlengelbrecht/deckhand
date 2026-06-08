import { describe, expect, it } from 'vitest';
import { id, mcpReportHealth } from '@deckhand/contracts';
import { AGENT_VERSION, buildAgentMcpServer, buildHealthReport } from './mcp-server.js';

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
    // The server builds without throwing — registering reportHealth (live) plus
    // the inert spawnSession/runGate/openTerminalStream tools.
    const server = buildAgentMcpServer({ hostId, uptimeSec: () => 1 });
    expect(server).toBeDefined();
  });
});
