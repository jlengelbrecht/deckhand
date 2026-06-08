import { SetMetadata } from '@nestjs/common';
import type { ApiScope } from '@deckhand/contracts';

/** Reflector keys read by the {@link ScopedTokenGuard}. */
export const REQUIRED_SCOPES_KEY = 'deckhand:requiredScopes';
export const OPERATOR_ONLY_KEY = 'deckhand:operatorOnly';

/**
 * Require a scoped-token caller to hold every listed scope (FR-10). An
 * operator-session caller (browser) satisfies any scope requirement by full
 * authority. A token missing a required scope is rejected 403 (AC2).
 */
export const RequireScopes = (...scopes: ApiScope[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_SCOPES_KEY, scopes);

/**
 * Restrict a route to the operator (browser session) only — a scoped token is
 * rejected 403 even with scopes. Prevents a token from minting/escalating
 * tokens (privilege-escalation defense). Applied to the token-management routes.
 */
export const OperatorOnly = (): MethodDecorator & ClassDecorator =>
  SetMetadata(OPERATOR_ONLY_KEY, true);
