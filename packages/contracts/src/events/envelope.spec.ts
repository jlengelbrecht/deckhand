import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  WS_CONTROL_ACK,
  WS_CONTROL_ERROR,
  WS_EVENT_NAMES,
  connectionAckSchema,
  eventEnvelopeSchema,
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

  it('exposes all seven FR-32 event names', () => {
    expect(WS_EVENT_NAMES).toHaveLength(7);
    expect(WS_EVENT_NAMES).toContain('decision.flagged');
    expect(WS_EVENT_NAMES).toContain('budget.exceeded');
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
