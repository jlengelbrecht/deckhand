// WebSocket event envelope + the canonical FR-32 event-name set (AR-1).
// Event names follow `domain.entity.action`. Every event ships inside the
// versioned envelope `{ type, version, ts, data }`. Defined once here.
import { z } from 'zod';
import {
  agentIdSchema,
  approvalIdSchema,
  hostIdSchema,
  projectIdSchema,
  sessionIdSchema,
} from '../ids.js';
import {
  APPROVAL_TOOL_NAME_MAX,
  APPROVAL_TOOL_SUMMARY_MAX,
  hostReachabilitySchema,
  sessionStatusSchema,
} from '../api/index.js';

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
  // A gated tool call is awaiting an approve/deny decision (FR-13 / AR-17; Story
  // 2.5). Drives the inline approve/deny prompt in the terminal (UX-DR6).
  'session.approval.requested',
  // A pending hook-gate was resolved — approved, denied, or expired (Story 2.5).
  'session.approval.resolved',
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

/**
 * Payload of `session.approval.requested` (FR-13 / AR-17; Story 2.5). Emitted
 * when the Agent's `PreToolUse` hook pauses a gated tool call and no always-allow
 * rule matches — the operator must approve/deny. Carries the tool name + a human
 * one-liner so the browser can render the inline prompt (UX-DR6) and set the
 * session's `blockedReason` without a refetch.
 */
export const sessionApprovalRequestedSchema = z.object({
  approvalId: approvalIdSchema,
  sessionId: sessionIdSchema,
  hostId: hostIdSchema,
  projectId: projectIdSchema,
  toolName: z.string().max(APPROVAL_TOOL_NAME_MAX),
  toolSummary: z.string().max(APPROVAL_TOOL_SUMMARY_MAX),
  requestedAt: z.iso.datetime(),
});
export type SessionApprovalRequested = z.infer<typeof sessionApprovalRequestedSchema>;

/**
 * Payload of `session.approval.resolved` (Story 2.5). Emitted when a pending
 * gate settles — by an operator decision, an auto-approving always-allow rule, or
 * a fail-closed expiry. `scope` is `always` when an always-allow rule was
 * recorded (AC3), `once` for a one-off decision, null for an expiry. Drives the
 * browser to clear the inline prompt and reconcile the session tile (UX-DR20).
 */
export const sessionApprovalResolvedSchema = z.object({
  approvalId: approvalIdSchema,
  sessionId: sessionIdSchema,
  status: z.enum(['approved', 'denied', 'expired']),
  scope: z.enum(['once', 'always']).nullable(),
  resolvedAt: z.iso.datetime(),
});
export type SessionApprovalResolved = z.infer<typeof sessionApprovalResolvedSchema>;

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
