import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { id } from '../ids.js';
import {
  WS_CONTROL_ACK,
  WS_CONTROL_ERROR,
  WS_EVENT_NAMES,
  connectionAckSchema,
  eventEnvelopeSchema,
  hostReachabilityChangedSchema,
  sessionApprovalRequestedSchema,
  sessionApprovalResolvedSchema,
  sessionStatusChangedSchema,
  wsEnvelopeSchema,
} from './index.js';

describe('WS event envelope', () => {
  const schema = eventEnvelopeSchema(z.object({ sessionId: z.string() }));

  it('accepts a well-formed versioned envelope', () => {
    const parsed = schema.parse({
      type: 'session.status.changed',
      version: 1,
      ts: '2026-06-06T12:00:00Z',
      data: { sessionId: 'ses_01JABCDEFGHJKMNPQRSTVWXYZ0' },
    });
    expect(parsed.version).toBe(1);
  });

  it('rejects unknown event types', () => {
    expect(() =>
      schema.parse({ type: 'not.a.real.event', version: 1, ts: '2026-06-06T12:00:00Z', data: { sessionId: 'x' } }),
    ).toThrow();
  });

  it('rejects non-ISO timestamps and non-integer versions', () => {
    expect(() =>
      schema.parse({ type: 'gate.failed', version: 1, ts: 'not-a-date', data: { sessionId: 'x' } }),
    ).toThrow();
    expect(() =>
      schema.parse({ type: 'gate.failed', version: 1.5, ts: '2026-06-06T12:00:00Z', data: { sessionId: 'x' } }),
    ).toThrow();
  });

  it('rejects version 0 — wire versions start at 1', () => {
    expect(() =>
      schema.parse({ type: 'gate.failed', version: 0, ts: '2026-06-06T12:00:00Z', data: { sessionId: 'x' } }),
    ).toThrow();
  });

  it('exposes the FR-32 event names plus the Story 2.1/2.5 events', () => {
    expect(WS_EVENT_NAMES).toHaveLength(10);
    expect(WS_EVENT_NAMES).toContain('decision.flagged');
    expect(WS_EVENT_NAMES).toContain('budget.exceeded');
    expect(WS_EVENT_NAMES).toContain('host.reachability.changed');
    expect(WS_EVENT_NAMES).toContain('session.approval.requested');
    expect(WS_EVENT_NAMES).toContain('session.approval.resolved');
  });
});

describe('host.reachability.changed payload (Story 2.1)', () => {
  const hostId = id.host.generate();
  const agentId = id.agent.generate();

  it('accepts a reachable transition carrying the agt_ id', () => {
    const data = {
      hostId,
      reachability: 'reachable' as const,
      agentId,
      lastSeenAt: '2026-06-07T12:00:00.000Z',
    };
    expect(hostReachabilityChangedSchema.parse(data)).toEqual(data);
  });

  it('accepts an unreachable transition with a null agentId/lastSeenAt', () => {
    const data = { hostId, reachability: 'unreachable' as const, agentId: null, lastSeenAt: null };
    expect(hostReachabilityChangedSchema.parse(data)).toEqual(data);
  });

  it('rides the versioned event envelope under its event name', () => {
    const envelope = eventEnvelopeSchema(hostReachabilityChangedSchema).parse({
      type: 'host.reachability.changed',
      version: 1,
      ts: '2026-06-07T12:00:00.000Z',
      data: { hostId, reachability: 'reachable', agentId, lastSeenAt: '2026-06-07T12:00:00.000Z' },
    });
    expect(envelope.data.hostId).toBe(hostId);
  });

  it('rejects a wrong-domain hostId and an unknown reachability', () => {
    expect(
      hostReachabilityChangedSchema.safeParse({
        hostId: id.session.generate(),
        reachability: 'reachable',
        agentId,
        lastSeenAt: null,
      }).success,
    ).toBe(false);
    expect(
      hostReachabilityChangedSchema.safeParse({
        hostId,
        reachability: 'maybe',
        agentId,
        lastSeenAt: null,
      }).success,
    ).toBe(false);
  });
});

describe('session.status.changed payload (Story 2.3)', () => {
  const sessionId = id.session.generate();
  const hostId = id.host.generate();
  const projectId = id.project.generate();

  it('accepts a running transition with a null endedAt', () => {
    const data = { sessionId, status: 'running' as const, hostId, projectId, endedAt: null };
    expect(sessionStatusChangedSchema.parse(data)).toEqual(data);
  });

  it('accepts a terminal transition carrying endedAt', () => {
    const data = {
      sessionId,
      status: 'terminated' as const,
      hostId,
      projectId,
      endedAt: '2026-06-08T12:00:00.000Z',
    };
    expect(sessionStatusChangedSchema.parse(data)).toEqual(data);
  });

  it('rides the versioned event envelope under its event name', () => {
    const envelope = eventEnvelopeSchema(sessionStatusChangedSchema).parse({
      type: 'session.status.changed',
      version: 1,
      ts: '2026-06-08T12:00:00.000Z',
      data: { sessionId, status: 'exited', hostId, projectId, endedAt: '2026-06-08T12:00:00.000Z' },
    });
    expect(envelope.data.sessionId).toBe(sessionId);
  });

  it('rejects a wrong-domain sessionId and an unknown status', () => {
    expect(
      sessionStatusChangedSchema.safeParse({
        sessionId: id.host.generate(),
        status: 'running',
        hostId,
        projectId,
        endedAt: null,
      }).success,
    ).toBe(false);
    expect(
      sessionStatusChangedSchema.safeParse({ sessionId, status: 'zombie', hostId, projectId, endedAt: null })
        .success,
    ).toBe(false);
  });
});

describe('session.approval.* payloads (Story 2.5)', () => {
  const approvalId = id.approval.generate();
  const sessionId = id.session.generate();
  const hostId = id.host.generate();
  const projectId = id.project.generate();

  it('accepts a requested payload and rides its envelope', () => {
    const data = {
      approvalId,
      sessionId,
      hostId,
      projectId,
      toolName: 'Bash',
      toolSummary: 'Bash: `npm test`',
      requestedAt: '2026-06-08T12:00:00.000Z',
    };
    expect(sessionApprovalRequestedSchema.parse(data)).toEqual(data);
    const envelope = eventEnvelopeSchema(sessionApprovalRequestedSchema).parse({
      type: 'session.approval.requested',
      version: 1,
      ts: '2026-06-08T12:00:00.000Z',
      data,
    });
    expect(envelope.data.approvalId).toBe(approvalId);
  });

  it('accepts each resolved status with the right scope shape', () => {
    for (const [status, scope] of [
      ['approved', 'once'],
      ['approved', 'always'],
      ['denied', 'once'],
      ['expired', null],
    ] as const) {
      const data = { approvalId, sessionId, status, scope, resolvedAt: '2026-06-08T12:00:00.000Z' };
      expect(sessionApprovalResolvedSchema.parse(data)).toEqual(data);
    }
  });

  it('rejects a wrong-domain approvalId and an unknown status', () => {
    expect(
      sessionApprovalResolvedSchema.safeParse({
        approvalId: id.session.generate(),
        sessionId,
        status: 'approved',
        scope: 'once',
        resolvedAt: '2026-06-08T12:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      sessionApprovalResolvedSchema.safeParse({
        approvalId,
        sessionId,
        status: 'maybe',
        scope: null,
        resolvedAt: '2026-06-08T12:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});

describe('WS control frames (Story 1.5)', () => {
  it('accepts a connection.ack control frame on the permissive envelope', () => {
    const frame = wsEnvelopeSchema.parse({
      type: WS_CONTROL_ACK,
      version: 1,
      ts: '2026-06-07T12:00:00Z',
      data: { principalKind: 'scoped-token', scopes: ['identity:read'] },
    });
    expect(frame.type).toBe('connection.ack');
    expect(connectionAckSchema.parse(frame.data).principalKind).toBe('scoped-token');
  });

  it('accepts an RFC 9457 error control frame (free-string type)', () => {
    const frame = wsEnvelopeSchema.parse({
      type: WS_CONTROL_ERROR,
      version: 1,
      ts: '2026-06-07T12:00:00Z',
      data: { type: 'about:blank', title: 'Unauthorized', status: 401 },
    });
    expect(frame.type).toBe('error');
  });

  it('still rejects non-ISO ts and non-integer version on the control envelope', () => {
    expect(() =>
      wsEnvelopeSchema.parse({ type: 'error', version: 1, ts: 'nope', data: {} }),
    ).toThrow();
    expect(() =>
      wsEnvelopeSchema.parse({ type: 'error', version: 0, ts: '2026-06-07T12:00:00Z', data: {} }),
    ).toThrow();
  });
});
