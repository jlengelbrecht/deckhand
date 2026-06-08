import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { ApiScope, PrincipalKind } from '@deckhand/contracts';

/**
 * The authenticated caller resolved by the global {@link AuthGuard} (FR-2/FR-10).
 * An `operator-session` principal (browser cookie) carries full operator
 * authority; a `scoped-token` principal (bearer) carries only its explicit
 * `scopes`. Scope enforcement is the {@link ScopedTokenGuard}'s job.
 */
export interface Principal {
  kind: PrincipalKind;
  operatorId: string;
  /** Explicit scope set for a token; empty for an operator session (full authority via `kind`). */
  scopes: ApiScope[];
  tokenId: string | null;
}

/** Request shape the guards read/populate (cookie + bearer header + principal). */
export interface PrincipalRequest {
  cookies?: Record<string, string>;
  headers?: Record<string, string | string[] | undefined>;
  operator?: { id: string };
  principal?: Principal;
}

/** `@CurrentPrincipal()` — inject the resolved principal into a handler. */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal | undefined =>
    ctx.switchToHttp().getRequest<PrincipalRequest>().principal,
);

/** Extract a bearer token from an `Authorization` header value. The auth scheme
 * is matched case-insensitively per RFC 7235 (`Bearer`/`bearer` both accepted). */
export function extractBearer(authorization: string | string[] | undefined): string | null {
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : null;
}
