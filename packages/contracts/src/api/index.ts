// REST API DTOs as Zod schemas (AR-1, AR-4). These feed three consumers from
// one definition: request/response validation (NestJS Zod pipe, Story 1.5),
// generated TS client types, and the OpenAPI 3.1 surface (see ../openapi.ts).
// Story 1.1 ships the minimal set needed to make the pipeline + drift gate real;
// the full surface lands with the Secure API (Story 1.5).
import { z } from 'zod';
import {
  agentIdSchema,
  approvalIdSchema,
  hostIdSchema,
  operatorIdSchema,
  projectIdSchema,
  sessionIdSchema,
  tokenIdSchema,
} from '../ids.js';

/** Liveness/readiness payload for GET /health. */
export const healthSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
});
export type Health = z.infer<typeof healthSchema>;

/** RFC 9457 problem-details — the uniform error envelope across REST + WS. */
export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
});
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

// --- Operator authentication (FR-2, AR-5; Story 1.4) -----------------------
// Single-operator auth: WebAuthn/passkey primary + TOTP fallback → server-side
// session cookie. The endpoints that carry a WebAuthn ceremony pass through the
// blobs defined by the WebAuthn spec / `@simplewebauthn/*` types — those are NOT
// ours to redefine, so they ride a permissive object schema and are validated
// structurally by SimpleWebAuthn server-side. The wire DTOs we DO own are below.

/** GET /auth/session — current auth + first-run state for the web client. */
export const authSessionSchema = z.object({
  authenticated: z.boolean(),
  // True when zero operators exist → the web app routes to first-run setup (AC1).
  setupRequired: z.boolean(),
  operator: z
    .object({
      id: operatorIdSchema,
      email: z.string(),
    })
    .nullable(),
});
export type AuthSession = z.infer<typeof authSessionSchema>;

/** First-run setup kickoff — the one operator's email (AC1). */
export const setupBeginRequestSchema = z.object({
  email: z.string().email().max(254),
});
export type SetupBeginRequest = z.infer<typeof setupBeginRequestSchema>;

/** TOTP code submission — enrollment confirm + the login fallback (AC1, AC3). */
export const totpVerifyRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
});
export type TotpVerifyRequest = z.infer<typeof totpVerifyRequestSchema>;

/**
 * TOTP enrollment material returned by setup begin: the `otpauth://` URI for an
 * authenticator app + the base32 secret for manual entry. The secret is shown
 * once during enrollment; at rest it is encrypted, never returned again.
 */
export const totpEnrollmentSchema = z.object({
  otpauthUri: z.string(),
  secret: z.string(),
});
export type TotpEnrollment = z.infer<typeof totpEnrollmentSchema>;

// NOTE: WebAuthn ceremony blobs (registration/authentication options + the
// authenticator response) are owned by the WebAuthn spec / `@simplewebauthn/*`
// types. We do NOT redefine them here — the auth endpoints carry them opaquely
// and SimpleWebAuthn's `verify*` functions validate their structure server-side.

// --- Secure API: scoped, revocable tokens (FR-9/FR-10, AR-6; Story 1.5) -----
// Non-browser clients (agent, mobile, glasses) authenticate with an opaque
// bearer token carrying an EXPLICIT scope set. The scope vocabulary is defined
// here (SSOT) and grows per-FR. v1 enforces `identity:read`; `tokens:read`
// exists so the out-of-scope rejection path (AC2) is exercisable.

/** Identity of an authenticated caller. */
export const principalKindSchema = z.enum(['operator-session', 'scoped-token']);
export type PrincipalKind = z.infer<typeof principalKindSchema>;

/** The scope vocabulary for scoped tokens. Operator sessions hold all scopes. */
export const API_SCOPES = [
  'identity:read',
  'tokens:read',
  'hosts:read',
  'hosts:write',
  'projects:read',
  'projects:write',
  // A Per-Host Agent presents a token scoped to exactly this to open its
  // outbound MCP channel (FR-4, AC2; Story 2.1). Carries no REST authority.
  'agents:connect',
  // Coding-Agent session control (FR-5/FR-6; Story 2.2 spawn, 2.3 list/attach/
  // terminate). `sessions:write` authorizes spawn (and later terminate);
  // `sessions:read` authorizes list/get.
  'sessions:read',
  'sessions:write',
  // Open a terminal PTY stream to an OWNED session (FR-7; Story 2.4). Distinct
  // from `sessions:write` (lifecycle) so a token can attach a terminal without
  // being able to terminate — least-privilege. The operator session cookie
  // carries full authority (empty scopes); a scoped token must carry this.
  // REUSED for the remote-desktop pane (FR-8; Story 2.6, AC2 "same auth as the
  // terminal") — attaching a desktop stream is the same authority as a terminal,
  // so no new scope is minted.
  'sessions:attach',
  // Resolve a hook-gate approval (approve/deny) for an OWNED session (FR-13;
  // Story 2.5). Distinct from `sessions:write` (lifecycle) and `sessions:attach`
  // (terminal) — least-privilege. The operator session cookie carries full
  // authority (empty scopes); a scoped token must carry this.
  'sessions:approve',
] as const;
export const apiScopeSchema = z.enum(API_SCOPES);
export type ApiScope = z.infer<typeof apiScopeSchema>;

/** POST /api/v1/tokens — the operator issues a scoped token. */
export const tokenIssueRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(apiScopeSchema)
    .min(1)
    .refine((s) => new Set(s).size === s.length, { message: 'scopes must be unique' }),
});
export type TokenIssueRequest = z.infer<typeof tokenIssueRequestSchema>;

/**
 * Response to a token issue. The plaintext `token` is returned ONCE, only here;
 * at rest only its SHA-256 hash is stored and it is never returned again.
 */
export const tokenIssuedSchema = z.object({
  id: tokenIdSchema,
  name: z.string(),
  scopes: z.array(apiScopeSchema),
  token: z.string(),
  createdAt: z.iso.datetime(),
});
export type TokenIssued = z.infer<typeof tokenIssuedSchema>;

/** GET /api/v1/tokens — token metadata; NEVER includes the secret/hash. */
export const tokenSummarySchema = z.object({
  id: tokenIdSchema,
  name: z.string(),
  scopes: z.array(apiScopeSchema),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
});
export type TokenSummary = z.infer<typeof tokenSummarySchema>;

/**
 * GET /api/v1/identity — the representative protected resource that proves the
 * dual-guard + scope model. `scopes` is the explicit set for a token principal,
 * or `['*']` for an operator-session principal (full operator authority).
 */
export const identityResponseSchema = z.object({
  principalKind: principalKindSchema,
  operatorId: operatorIdSchema,
  scopes: z.array(z.string()),
  tokenId: tokenIdSchema.nullable(),
});
export type IdentityResponse = z.infer<typeof identityResponseSchema>;

// --- Host & multi-project registry (FR-3; Story 1.6) -----------------------
// The operator registers Dev VMs (hosts) and binds projects to a repo, host(s),
// and a declared Framework. Every session/gate/git/board action (Epics 2-4)
// resolves to a registered host + project via these records, or is refused.
// NOTE: the Per-Host Agent + live connectivity are Epic 2 (FR-4) — in v1 a
// host's `reachability`/`agentId`/`lastSeenAt` are recorded with defaults and
// surfaced; nothing dials the host yet.

/** A host's last-known reachability. `unknown` until an Agent connects (Epic 2). */
export const hostReachabilitySchema = z.enum(['unknown', 'reachable', 'unreachable']);
export type HostReachability = z.infer<typeof hostReachabilitySchema>;

/**
 * A host's remote-desktop capability (FR-8, AR-12; Story 2.6). VNC is the
 * universal default; RDP is optional per host (config-advertised — only VNC is
 * rendered in v1, RDP is reserved). The Per-Host Agent is the source of truth: it
 * declares this in its `reportHealth` reply from its own env config, and the
 * Control Plane mirrors it onto the host row. `null` (absent) ⇒ no remote desktop
 * configured — the operator's desktop pane is simply not offered (terminal-only
 * fallback, AC3).
 */
export const remoteDesktopTypeSchema = z.enum(['vnc', 'rdp']);
export type RemoteDesktopType = z.infer<typeof remoteDesktopTypeSchema>;

/** POST /api/v1/hosts — register a Dev VM. */
export const hostCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().min(1).max(255),
});
export type HostCreateRequest = z.infer<typeof hostCreateRequestSchema>;

/** GET /api/v1/hosts — a registered host. `agentId`/`lastSeenAt` land in Epic 2. */
export const hostSummarySchema = z.object({
  id: hostIdSchema,
  name: z.string(),
  address: z.string(),
  reachability: hostReachabilitySchema,
  agentId: agentIdSchema.nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
  // The host's remote-desktop capability (FR-8; Story 2.6), mirrored from the
  // Agent's `reportHealth` declaration. `null` ⇒ not configured: the web hides
  // the desktop pane and the browser gateway refuses an attach (AC3).
  remoteDesktopType: remoteDesktopTypeSchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type HostSummary = z.infer<typeof hostSummarySchema>;

/** The framework a project is driven by. Forward-looking vocabulary; only `bmad` in v1. */
export const projectFrameworkSchema = z.enum(['bmad']);
export type ProjectFramework = z.infer<typeof projectFrameworkSchema>;

/** POST /api/v1/projects — bind a project to a repo, host(s), and a Framework. */
export const projectCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  repoUrl: z.string().trim().min(1).max(500),
  framework: projectFrameworkSchema,
  hostIds: z
    .array(hostIdSchema)
    .min(1)
    .refine((h) => new Set(h).size === h.length, { message: 'hostIds must be unique' }),
});
export type ProjectCreateRequest = z.infer<typeof projectCreateRequestSchema>;

/** GET /api/v1/projects — a registered project with its bound host ids. */
export const projectSummarySchema = z.object({
  id: projectIdSchema,
  name: z.string(),
  repoUrl: z.string(),
  framework: projectFrameworkSchema,
  hostIds: z.array(hostIdSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

// --- Coding-Agent sessions (FR-5/FR-6; Story 2.2) --------------------------
// The operator spawns a Coding-Agent session on a registered, reachable host
// bound to a project. `normal` is interactive; `unattended` is skip-permissions
// and is refused until a Safety Envelope is active (AR-16, Epic 5). The Session
// is the `ses_` domain entity — distinct from the `OperatorSession` auth row.
// Story 2.3 completes the lifecycle: spawn sets `spawning` → `running` | `failed`;
// terminate sets `terminated`; a process that ends on its own is reconciled to
// `exited`; `blocked` (awaiting the human) is *rendered* here but *driven* by the
// hook-gating callback in Story 2.5. Every transition fans out a versioned
// `session.status.changed` event (see ../events).

/** Interactive (`normal`) vs skip-permissions (`unattended`) spawn (FR-5). */
export const sessionModeSchema = z.enum(['normal', 'unattended']);
export type SessionMode = z.infer<typeof sessionModeSchema>;

/**
 * A session's lifecycle state (Story 2.3 full surface):
 * - `spawning`/`running`/`failed` — the spawn path (Story 2.2).
 * - `terminated` — the operator terminated it (AC4).
 * - `exited` — the Coding-Agent process ended on its own (reconciled, AC2).
 * - `blocked` — awaiting the human; rendered amber + sorts first (AC5). No path
 *   sets it in 2.3 — Story 2.5's hook-gating callback drives it.
 */
export const sessionStatusSchema = z.enum([
  'spawning',
  'running',
  'blocked',
  'terminated',
  'exited',
  'failed',
]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

/** POST /api/v1/sessions — spawn a session on a bound host+project (AC1). */
export const sessionSpawnRequestSchema = z.object({
  hostId: hostIdSchema,
  projectId: projectIdSchema,
  mode: sessionModeSchema,
});
export type SessionSpawnRequest = z.infer<typeof sessionSpawnRequestSchema>;

/**
 * GET/POST /api/v1/sessions — a spawned session. `agentPid`/`startedAt` are the
 * Agent-reported OS pid + start time (observability, NFR-6), null until the
 * Coding-Agent process is confirmed running. `endedAt` is set when the session
 * reaches a terminal state (`terminated`/`exited`/`failed`). `blockedReason` is
 * the inline prompt shown on a blocked tile (AC5) — always null in 2.3; Story
 * 2.5's hook-gating callback populates it.
 */
export const sessionSummarySchema = z.object({
  id: sessionIdSchema,
  hostId: hostIdSchema,
  projectId: projectIdSchema,
  mode: sessionModeSchema,
  status: sessionStatusSchema,
  agentPid: z.number().int().nonnegative().nullable(),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
  blockedReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

// --- Co-pilot hook-gate approvals (FR-13 / AR-17; Story 2.5) ----------------
// When the session's Coding-Agent fires a `PreToolUse` hook for a gated tool
// call (MCP + Bash/Edit/Write by default) and no always-allow rule matches, the
// session goes `blocked` and the operator approves/denies inline in the terminal
// (UX-DR6). The decision is a REST mutation; the result reconciles via the
// `session.approval.*` WS events (UX-DR20).

/** A hook-gate approval's lifecycle state. */
export const approvalStatusSchema = z.enum(['pending', 'approved', 'denied', 'expired']);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/**
 * Bounds on the agent-supplied gate strings (Story 2.5 review). The agent's
 * `describeTool` populates these host-side (AR-24) and they flow into a persisted
 * DB row + the inline browser prompt — cap them generously (a real command / path /
 * canonical-JSON input fits) but never unbounded. Home is `api` (the lowest layer
 * `mcp` and `events` both already import from — avoids an import cycle); the agent
 * truncates to these so a legit-but-huge value is bounded, not fail-closed-rejected.
 */
export const APPROVAL_TOOL_NAME_MAX = 256;
export const APPROVAL_TOOL_SUMMARY_MAX = 8_192;
export const APPROVAL_RULE_SIGNATURE_MAX = 8_192;
/** Max decision reason — matches the MCP `resolveApproval` arg cap. */
export const APPROVAL_REASON_MAX = 500;

/**
 * POST /api/v1/sessions/{sessionId}/approvals/{approvalId} — the operator's
 * decision. `scope: 'always'` on an approve records an always-allow rule so
 * matching future calls auto-approve without re-prompting (AC3); `once` is a
 * one-off. A deny is always one-off — `scope: 'always'` with `deny` is rejected as
 * contradictory rather than silently ignored.
 */
export const resolveApprovalRequestSchema = z
  .object({
    decision: z.enum(['approve', 'deny']),
    scope: z.enum(['once', 'always']),
  })
  .refine((v) => !(v.decision === 'deny' && v.scope === 'always'), {
    message: 'a deny is always one-off — scope:always is only valid with approve',
    path: ['scope'],
  });
export type ResolveApprovalRequest = z.infer<typeof resolveApprovalRequestSchema>;

/**
 * GET …/approvals (and the POST result) — a hook-gate approval. `toolSummary` is
 * the human one-liner shown inline (e.g. `` Bash: `npm test` ``). `scope`/`reason`
 * /`resolvedAt` are null until the gate is resolved; a denied/expired row keeps
 * the denial visible in the session (AC4).
 */
export const sessionApprovalSummarySchema = z.object({
  id: approvalIdSchema,
  sessionId: sessionIdSchema,
  toolName: z.string().max(APPROVAL_TOOL_NAME_MAX),
  toolSummary: z.string().max(APPROVAL_TOOL_SUMMARY_MAX),
  status: approvalStatusSchema,
  scope: z.enum(['once', 'always']).nullable(),
  reason: z.string().max(APPROVAL_REASON_MAX).nullable(),
  requestedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
});
export type SessionApprovalSummary = z.infer<typeof sessionApprovalSummarySchema>;

/**
 * Registry of named API schemas. Each entry becomes a
 * `components.schemas.<Name>` in the generated OpenAPI document. Order here is
 * the serialization order; keep it stable.
 */
export const apiSchemas = {
  Health: healthSchema,
  ProblemDetails: problemDetailsSchema,
  AuthSession: authSessionSchema,
  SetupBeginRequest: setupBeginRequestSchema,
  TotpVerifyRequest: totpVerifyRequestSchema,
  TotpEnrollment: totpEnrollmentSchema,
  ApiScope: apiScopeSchema,
  TokenIssueRequest: tokenIssueRequestSchema,
  TokenIssued: tokenIssuedSchema,
  TokenSummary: tokenSummarySchema,
  IdentityResponse: identityResponseSchema,
  HostCreateRequest: hostCreateRequestSchema,
  HostSummary: hostSummarySchema,
  ProjectCreateRequest: projectCreateRequestSchema,
  ProjectSummary: projectSummarySchema,
  SessionSpawnRequest: sessionSpawnRequestSchema,
  SessionSummary: sessionSummarySchema,
  ResolveApprovalRequest: resolveApprovalRequestSchema,
  SessionApprovalSummary: sessionApprovalSummarySchema,
} as const;

export type ApiSchemaName = keyof typeof apiSchemas;
