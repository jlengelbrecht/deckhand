// WebSocket event envelope + the canonical FR-32 event-name set (AR-1).
// Event names follow `domain.entity.action`. Every event ships inside the
// versioned envelope `{ type, version, ts, data }`. Defined once here.
import { z } from 'zod';

export const WS_EVENT_NAMES = [
  'session.status.changed',
  'gate.failed',
  'card.moved',
  'pr.opened',
  'decision.flagged',
  'budget.exceeded',
  'run.ended',
] as const;

export type WsEventName = (typeof WS_EVENT_NAMES)[number];

export const wsEventNameSchema = z.enum(WS_EVENT_NAMES);

/**
 * Versioned event envelope. `ts` is an ISO-8601 UTC string; `version` is an
 * integer for forward compatibility; `data` is a domain-typed payload.
 */
export const eventEnvelopeSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.object({
    type: wsEventNameSchema,
    version: z.number().int().positive(),
    ts: z.iso.datetime(),
    data,
  });

/** Envelope with an unconstrained payload — used for typing at the edges. */
export const anyEventEnvelopeSchema = eventEnvelopeSchema(z.unknown());

export interface EventEnvelope<T = unknown> {
  type: WsEventName;
  version: number;
  ts: string;
  data: T;
}
