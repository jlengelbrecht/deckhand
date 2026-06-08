// WebSocket event envelope + the canonical FR-32 event-name set (AR-1).
// Event names follow `domain.entity.action`. Every event ships inside the
// versioned envelope `{ type, version, ts, data }`. Defined once here.
import { z } from 'zod';
import { agentIdSchema, hostIdSchema, projectIdSchema, sessionIdSchema } from '../ids.js';
import { hostReachabilitySchema, sessionStatusSchema } from '../api/index.js';

export const WS_EVENT_NAMES = [
  'session.status.changed',
  'gate.failed',
  'card.moved',
  'pr.opened',
  'decision.flagged',
  'budget.exceeded',
  'run.ended',
  // A Per-Host Agent connected/disconnected, flipping a host's reachability in
  // the registry (FR-4, AC4; Story 2.1). Drives the Settings Registry state pill
  // live (UX-DR3/UX-DR20).
  'host.reachability.changed',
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

/**
 * Payload of `host.reachability.changed` (Story 2.1). Emitted when an Agent
 * registers (→ `reachable`) or its channel drops (→ `unreachable`). `agentId` is
 * the `agt_` id of the connection that triggered the change (null when a
 * disconnect leaves the host with no Agent); `lastSeenAt` is the registry's
 * last-contact timestamp at the moment of the change.
 */
export const hostReachabilityChangedSchema = z.object({
  hostId: hostIdSchema,
  reachability: hostReachabilitySchema,
  agentId: agentIdSchema.nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
});
export type HostReachabilityChanged = z.infer<typeof hostReachabilityChangedSchema>;

/**
 * Payload of `session.status.changed` (Story 2.3). Emitted on every Session
 * lifecycle transition the Control Plane drives — spawn (`running`/`failed`),
 * terminate (`terminated`), and reconcile (`exited`) — so the single-pane
 * Sessions view (UX-DR3/DR5/DR20) reflects live state without polling. The
 * payload carries enough to update a tile optimistically; the client also
 * refetches the authoritative list on receipt. `endedAt` is the ISO terminal
 * time (null while the session is still active).
 */
export const sessionStatusChangedSchema = z.object({
  sessionId: sessionIdSchema,
  status: sessionStatusSchema,
  hostId: hostIdSchema,
  projectId: projectIdSchema,
  endedAt: z.iso.datetime().nullable(),
});
export type SessionStatusChanged = z.infer<typeof sessionStatusChangedSchema>;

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
