import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTokenService } from '../modules/auth/api-token.service.js';
import { SessionService } from '../modules/auth/session.service.js';
import { SESSION_COOKIE } from './cookies.js';
import { extractBearer, type PrincipalRequest } from './principal.js';
import { problem } from './problem.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';

/**
 * Global app-level authentication guard (FR-2/FR-9, AR-5/AR-6). Registered as an
 * `APP_GUARD`, it denies every request — even behind the trusted tunnel —
 * unless it carries a valid credential, except routes marked `@Public()`. It
 * authenticates EITHER:
 *  - an operator session cookie (browser), or
 *  - an `Authorization: Bearer <token>` scoped token (non-browser clients).
 * Both are re-validated against the DB on every request (no stale grace, AC3/AC4)
 * and the resolved {@link Principal} is attached for the {@link ScopedTokenGuard}
 * and handlers. `req.operator` is kept populated for operator sessions
 * (backward-compat with the Story 1.4 auth handlers).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly tokens: ApiTokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<PrincipalRequest>();

    // 1. Browser: operator session cookie → full operator authority.
    const secret = req.cookies?.[SESSION_COOKIE];
    const session = secret ? await this.sessions.validate(secret) : null;
    if (session) {
      req.operator = { id: session.operatorId };
      req.principal = {
        kind: 'operator-session',
        operatorId: session.operatorId,
        scopes: [],
        tokenId: null,
      };
      return true;
    }

    // 2. Non-browser client: scoped bearer token → explicit scope set.
    const bearer = extractBearer(req.headers?.authorization);
    const token = bearer ? await this.tokens.validate(bearer) : null;
    if (token) {
      req.operator = { id: token.operatorId };
      req.principal = {
        kind: 'scoped-token',
        operatorId: token.operatorId,
        scopes: token.scopes,
        tokenId: token.tokenId,
      };
      return true;
    }

    throw new UnauthorizedException(
      problem(
        401,
        'Authentication required',
        'A valid operator session or scoped token is required.',
      ),
    );
  }
}
