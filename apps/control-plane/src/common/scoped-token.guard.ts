import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ApiScope } from '@deckhand/contracts';
import type { PrincipalRequest } from './principal.js';
import { problem } from './problem.js';
import { OPERATOR_ONLY_KEY, REQUIRED_SCOPES_KEY } from './scopes.decorator.js';

/**
 * Authorization guard for the Secure API (FR-10). Runs after the global
 * {@link AuthGuard} (which authenticates + attaches the principal) and enforces
 * the `@RequireScopes(...)` / `@OperatorOnly()` decorators:
 *  - no constraint declared → pass (so `@Public()` and unconstrained routes are
 *    unaffected);
 *  - operator-session principal → full authority, always allowed;
 *  - scoped token on an `@OperatorOnly()` route → 403 (no privilege escalation);
 *  - scoped token missing a required scope → 403 out-of-scope (AC2).
 */
@Injectable()
export class ScopedTokenGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const operatorOnly = this.reflector.getAllAndOverride<boolean>(OPERATOR_ONLY_KEY, targets);
    const required =
      this.reflector.getAllAndOverride<ApiScope[]>(REQUIRED_SCOPES_KEY, targets) ?? [];

    // No authorization constraint on this route → nothing to enforce.
    if (!operatorOnly && required.length === 0) return true;

    const principal = context.switchToHttp().getRequest<PrincipalRequest>().principal;
    if (!principal) {
      // AuthGuard guarantees a principal on constrained (non-public) routes.
      throw new ForbiddenException(problem(403, 'Forbidden', 'No authenticated principal.'));
    }

    // Operator sessions carry full authority — they satisfy every requirement.
    if (principal.kind === 'operator-session') return true;

    if (operatorOnly) {
      throw new ForbiddenException(
        problem(
          403,
          'Forbidden',
          'This action requires the operator session; scoped tokens are not permitted.',
        ),
      );
    }

    const missing = required.filter((scope) => !principal.scopes.includes(scope));
    if (missing.length > 0) {
      throw new ForbiddenException(
        problem(403, 'Insufficient scope', `Token is missing required scope(s): ${missing.join(', ')}.`),
      );
    }
    return true;
  }
}
