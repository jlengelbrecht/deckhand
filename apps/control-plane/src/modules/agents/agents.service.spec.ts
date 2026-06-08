import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { id } from '@deckhand/contracts';
import type { AuditService } from '../../common/audit.service.js';
import type { HostSummary } from '@deckhand/contracts';
import type { HostsService } from '../hosts/hosts.service.js';
import type { RealtimeGateway } from '../realtime/realtime.gateway.js';
import { AgentsService } from './agents.service.js';

interface AuditEvent {
  actor: string;
  action: string;
  target?: string;
  metadata?: Record<string, unknown>;
}

function fakeAudit(): { service: AuditService; events: AuditEvent[] } {
  const events: AuditEvent[] = [];
  const service = {
    record: (e: AuditEvent) => {
      events.push(e);
      return Promise.resolve();
    },
  } as unknown as AuditService;
  return { service, events };
}

interface Broadcast {
  type: string;
  data: unknown;
}
function fakeRealtime(): { service: RealtimeGateway; sent: Broadcast[] } {
  const sent: Broadcast[] = [];
  const service = {
    broadcast: (type: string, data: unknown) => sent.push({ type, data }),
  } as unknown as RealtimeGateway;
  return { service, sent };
}

/** In-memory HostsService stand-in capturing the write calls. */
function fakeHosts(
  owned: Set<string>,
  opts: { unreachableNoOp?: boolean } = {},
): {
  service: HostsService;
  calls: string[];
  lastSeenAt: string;
} {
  const lastSeenAt = '2026-06-07T12:00:00.000Z';
  const calls: string[] = [];
  const summary = (hostId: string, reachability: string, agentId: string | null): HostSummary =>
    ({
      id: hostId,
      name: 'dev-vm',
      address: '10.0.0.5',
      reachability,
      agentId,
      lastSeenAt,
      createdAt: lastSeenAt,
      updatedAt: lastSeenAt,
    }) as unknown as HostSummary;
  const service = {
    get: (operatorId: string, hostId: string) => {
      calls.push(`get:${hostId}`);
      if (!owned.has(hostId)) {
        return Promise.reject(new NotFoundException('No such host.'));
      }
      return Promise.resolve(summary(hostId, 'unknown', null));
    },
    markReachable: (hostId: string, agentId: string) => {
      calls.push(`markReachable:${hostId}`);
      return Promise.resolve(summary(hostId, 'reachable', agentId));
    },
    // Returns null when `opts.unreachableNoOp` — emulating the CAS no-op where a
    // newer connection (or a deleted host) means this teardown must not flap.
    markUnreachable: (hostId: string, agentId: string) => {
      calls.push(`markUnreachable:${hostId}:${agentId}`);
      return Promise.resolve(opts.unreachableNoOp ? null : summary(hostId, 'unreachable', null));
    },
    recordHealthTick: (hostId: string) => {
      calls.push(`recordHealthTick:${hostId}`);
      return Promise.resolve();
    },
  } as unknown as HostsService;
  return { service, calls, lastSeenAt };
}

const OP = id.operator.generate();
const HOST = id.host.generate();
const PRINCIPAL = { operatorId: OP, tokenId: id.token.generate() };

describe('AgentsService (Story 2.1)', () => {
  it('registers an owned host: markReachable + agent.registered audit + reachability event (AC4)', async () => {
    const hosts = fakeHosts(new Set([HOST]));
    const { service: audit, events } = fakeAudit();
    const { service: realtime, sent } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);

    const { agentId } = await svc.register(PRINCIPAL, { hostId: HOST, agentVersion: '0.0.0' });

    expect(id.agent.is(agentId)).toBe(true);
    expect(hosts.calls).toContain(`markReachable:${HOST}`);
    const registered = events.find((e) => e.action === 'agent.registered');
    expect(registered).toMatchObject({ actor: OP, target: HOST });
    expect(registered?.metadata).toMatchObject({ agentId, agentVersion: '0.0.0' });
    expect(sent).toEqual([
      {
        type: 'host.reachability.changed',
        data: { hostId: HOST, reachability: 'reachable', agentId, lastSeenAt: hosts.lastSeenAt },
      },
    ]);
  });

  it('rejects a valid token declaring an unknown/unowned host: audited, not marked reachable (AC3)', async () => {
    const hosts = fakeHosts(new Set()); // owns nothing
    const { service: audit, events } = fakeAudit();
    const { service: realtime, sent } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);

    await expect(
      svc.register(PRINCIPAL, { hostId: HOST, agentVersion: '0.0.0' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(hosts.calls).not.toContain(`markReachable:${HOST}`);
    expect(events).toEqual([
      {
        actor: OP,
        action: 'agent.rejected',
        target: HOST,
        metadata: { reason: 'unknown-or-unowned-host' },
      },
    ]);
    expect(sent).toEqual([]); // no event on rejection
  });

  it('deregisters on disconnect: markUnreachable + agent.disconnected audit + event (NFR-5)', async () => {
    const hosts = fakeHosts(new Set([HOST]));
    const { service: audit, events } = fakeAudit();
    const { service: realtime, sent } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);
    const agentId = id.agent.generate();

    await svc.deregister(OP, HOST, agentId);

    expect(hosts.calls).toEqual([`markUnreachable:${HOST}:${agentId}`]);
    expect(events).toEqual([
      { actor: OP, action: 'agent.disconnected', target: HOST, metadata: { agentId } },
    ]);
    expect(sent).toEqual([
      {
        type: 'host.reachability.changed',
        data: { hostId: HOST, reachability: 'unreachable', agentId: null, lastSeenAt: hosts.lastSeenAt },
      },
    ]);
  });

  it('deregister is a silent no-op when a newer connection owns the host (CAS, no flap)', async () => {
    const hosts = fakeHosts(new Set([HOST]), { unreachableNoOp: true });
    const { service: audit, events } = fakeAudit();
    const { service: realtime, sent } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);
    const agentId = id.agent.generate();

    await svc.deregister(OP, HOST, agentId);

    // The CAS rejected the stale teardown → no disconnect audit, no reachability event.
    expect(hosts.calls).toEqual([`markUnreachable:${HOST}:${agentId}`]);
    expect(events).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('records an anonymous rejection without a host to the append-only audit (AC3)', async () => {
    const hosts = fakeHosts(new Set());
    const { service: audit, events } = fakeAudit();
    const { service: realtime } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);

    await svc.recordRejection('anonymous', 'invalid-or-revoked-token');

    expect(events).toEqual([
      { actor: 'anonymous', action: 'agent.rejected', target: undefined, metadata: { reason: 'invalid-or-revoked-token' } },
    ]);
  });

  it('recordHealth bumps lastSeenAt only (no reachability event)', async () => {
    const hosts = fakeHosts(new Set([HOST]));
    const { service: audit } = fakeAudit();
    const { service: realtime, sent } = fakeRealtime();
    const svc = new AgentsService(hosts.service, audit, realtime);

    await svc.recordHealth(HOST);

    expect(hosts.calls).toEqual([`recordHealthTick:${HOST}`]);
    expect(sent).toEqual([]);
  });

  it('has NO arbitrary-command path — the CP reaches the VM only via typed tools, never child_process (AC5)', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    // Cover the whole Control-Plane → VM command surface introduced through 2.2:
    // the agent connection lifecycle AND the sessions module that drives spawns.
    // The CP must reach the VM ONLY via client.callTool — never a process spawn.
    const files = [
      'agents.service.ts',
      'agent-gateway.ts',
      'agent-connection.registry.ts',
      'session-reconciler.ts',
      'ws-tunnel-transport.ts',
      '../sessions/sessions.service.ts',
      '../sessions/sessions.controller.ts',
      // Story 2.4: the terminal relay pumps opaque bytes between two
      // authenticated peers — it must spawn no process and run no command.
      '../terminal/terminal-relay.service.ts',
      '../terminal/browser-terminal.gateway.ts',
      '../terminal/agent-terminal.gateway.ts',
      // Story 2.5: the co-pilot module brokers typed MCP approval calls + REST +
      // WS only — it must spawn no process and run no command (the AGENT spawns).
      '../co-pilot/approvals.service.ts',
      '../co-pilot/approval-await.coordinator.ts',
      '../co-pilot/co-pilot.controller.ts',
    ];
    for (const file of files) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/child_process|node:child_process|execSync|spawnSync|\bexec\(/);
    }
  });
});
