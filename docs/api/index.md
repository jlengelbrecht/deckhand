# Deckhand Secure API

This directory is the published OpenAPI 3.1 contract for the Deckhand Control
Plane (FR-9, AR-4, §12 OSS deliverable). [`openapi.json`](./openapi.json) is
generated from the Zod schemas in `packages/contracts` — the single source of
truth — and verified against them by the `contract-drift` CI gate. Do not edit
it by hand; run `pnpm --filter @deckhand/contracts generate:openapi`.

## One surface, two credentials

The Control Plane exposes exactly one ingress — the Secure API — with **no
privileged side-channel**. Every client consumes it:

- **Versioned REST** under `/api/v1/*` (OpenAPI 3.1).
- **WebSocket** at `/api/v1/ws` for live streams.

Two authentication schemes guard it:

| Scheme | Used by | Mechanism |
| --- | --- | --- |
| `operatorSession` | Browser | HttpOnly session cookie `deckhand.session` (WebAuthn/passkey + TOTP, FR-2/AR-5). Set by the `/auth/*` ceremonies. |
| `scopedToken` | Agent · mobile · glasses | `Authorization: Bearer dk_…` — an opaque, hashed-at-rest, **scoped**, independently **revocable** token (FR-10/AR-6). Not a JWT: revocation is immediate. |

The `/health` probe and the `/auth/*` bootstrap endpoints are public. Everything
else requires one of the two credentials.

## Scoped tokens

The operator issues tokens (browser session only — a token cannot mint or revoke
tokens):

- `POST /api/v1/tokens` — issue. The plaintext secret is returned **once**.
- `GET /api/v1/tokens` — list (metadata only; the secret is never returned).
- `DELETE /api/v1/tokens/{tokenId}` — revoke. The token is denied on its **next**
  request; all other tokens keep working.

A token carries an explicit scope set; an out-of-scope request is rejected `403`.
`GET /api/v1/identity` (scope `identity:read`) reflects the caller back and is the
reference resource for exercising the model.

## Errors

Every error — REST and WebSocket — uses the RFC 9457 problem-details envelope,
served as `application/problem+json` (REST) or inside the WS frame envelope
`{ type: "error", version, ts, data: <problem> }`. No stack traces or internals
are leaked.

## WebSocket frames

Frames share one envelope: `{ type, version, ts, data }`. On a successful
handshake the server sends `connection.ack`; on a rejected one it sends an
`error` frame then closes (`4401`). Domain event streams (`session.status.*`,
`gate.failed`, …) are added by later releases.
