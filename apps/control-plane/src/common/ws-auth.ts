// Shared WebSocket handshake authentication (FR-2/FR-9/FR-10). Both the realtime
// status gateway (`/api/v1/ws`) and the browser-terminal gateway
// (`/api/v1/terminal`, Story 2.4) authenticate an upgrade with the SAME
// dual-guard identities as REST: an operator session cookie (full authority) or
// a scoped bearer token (header, or `?token=` for browsers that cannot set WS
// headers). Extracted here so there is ONE implementation, not a copy per
// gateway. Kept dependency-light (structural validator interfaces, no module
// imports) so `common/` does not depend on `modules/`.
import type { IncomingMessage } from 'node:http';
import type { ApiScope } from '@deckhand/contracts';
import { SESSION_COOKIE } from './cookies.js';
import { extractBearer, type Principal } from './principal.js';

/** Minimal operator-session validator (satisfied by `SessionService`). */
export interface WsSessionValidator {
  validate(secret: string): Promise<{ operatorId: string } | null>;
}

/** Minimal scoped-token validator (satisfied by `ApiTokenService`). */
export interface WsTokenValidator {
  validate(
    secret: string,
  ): Promise<{ operatorId: string; scopes: ApiScope[]; tokenId: string } | null>;
}

/** Parse a `Cookie` header into a name→value map (the handshake has no cookie-parser). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

/**
 * Resolve the authenticated principal for a WS upgrade, or `null` if neither a
 * valid operator session cookie nor a valid scoped token is present. An operator
 * session yields full authority (empty `scopes`); a token yields its explicit
 * scope set (scope enforcement is the caller's job).
 */
export async function authenticateWs(
  request: IncomingMessage,
  sessions: WsSessionValidator,
  tokens: WsTokenValidator,
): Promise<Principal | null> {
  const cookies = parseCookies(request.headers.cookie);
  const secret = cookies[SESSION_COOKIE];
  const session = secret ? await sessions.validate(secret) : null;
  if (session) {
    return { kind: 'operator-session', operatorId: session.operatorId, scopes: [], tokenId: null };
  }

  const url = new URL(request.url ?? '/', 'http://localhost');
  const bearer = extractBearer(request.headers.authorization) ?? url.searchParams.get('token');
  const token = bearer ? await tokens.validate(bearer) : null;
  if (token) {
    return {
      kind: 'scoped-token',
      operatorId: token.operatorId,
      scopes: token.scopes,
      tokenId: token.tokenId,
    };
  }
  return null;
}
