// REST API DTOs as Zod schemas (AR-1, AR-4). These feed three consumers from
// one definition: request/response validation (NestJS Zod pipe, Story 1.5),
// generated TS client types, and the OpenAPI 3.1 surface (see ../openapi.ts).
// Story 1.1 ships the minimal set needed to make the pipeline + drift gate real;
// the full surface lands with the Secure API (Story 1.5).
import { z } from 'zod';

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
      id: z.string(),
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
export const API_SCOPES = ['identity:read', 'tokens:read'] as const;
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
  id: z.string(),
  name: z.string(),
  scopes: z.array(apiScopeSchema),
  token: z.string(),
  createdAt: z.iso.datetime(),
});
export type TokenIssued = z.infer<typeof tokenIssuedSchema>;

/** GET /api/v1/tokens — token metadata; NEVER includes the secret/hash. */
export const tokenSummarySchema = z.object({
  id: z.string(),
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
  operatorId: z.string(),
  scopes: z.array(z.string()),
  tokenId: z.string().nullable(),
});
export type IdentityResponse = z.infer<typeof identityResponseSchema>;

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
} as const;

export type ApiSchemaName = keyof typeof apiSchemas;
