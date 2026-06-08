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

// --- WS control frames (FR-9/AR-4; Story 1.5) -------------------------------
// The secure WS surface sends control frames — a `connection.ack` after a
// successful handshake and an RFC 9457 `error` frame on a rejected one — that
// are NOT FR-32 domain events. They ride a permissive envelope whose `type` is
// a free string, distinct from `eventEnvelopeSchema` (whose `type` is one of
// the FR-32 event names). The envelope shape is identical so a single client
// decoder handles both.

export const WS_CONTROL_ACK = 'connection.ack' as const;
export const WS_CONTROL_ERROR = 'error' as const;

/** Permissive `{ type, version, ts, data }` envelope for control + event frames. */
export const wsEnvelopeSchema = z.object({
  type: z.string(),
  version: z.number().int().positive(),
  ts: z.iso.datetime(),
  data: z.unknown(),
});
export interface WsEnvelope<T = unknown> {
  type: string;
  version: number;
  ts: string;
  data: T;
}

/** Payload of the `connection.ack` frame sent after a successful handshake. */
export const connectionAckSchema = z.object({
  principalKind: z.enum(['operator-session', 'scoped-token']),
  scopes: z.array(z.string()),
});
export type ConnectionAck = z.infer<typeof connectionAckSchema>;
