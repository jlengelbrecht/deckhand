import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { WS_EVENT_NAMES, eventEnvelopeSchema } from './index.js';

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
