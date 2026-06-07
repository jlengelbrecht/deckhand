import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SessionService } from '../modules/auth/session.service.js';
import { SESSION_COOKIE } from './cookies.js';
import { problem } from './problem.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';

interface GuardedRequest {
  cookies?: Record<string, string>;
  operator?: { id: string };
}

/**
 * Global app-level auth guard (FR-2, AR-5). Registered as `APP_GUARD`, it denies
 * every request without a valid operator session — even behind the trusted
 * tunnel — except routes marked `@Public()`. The session is validated against
 * the DB on each request (no stale grace, AC4) and the operator is attached to
 * the request for downstream handlers.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<GuardedRequest>();
    const secret = req.cookies?.[SESSION_COOKIE];
    const session = secret ? await this.sessions.validate(secret) : null;
    if (!session) {
      throw new UnauthorizedException(
        problem(401, 'Authentication required', 'A valid operator session is required.'),
      );
    }
    req.operator = { id: session.operatorId };
    return true;
  }
}
