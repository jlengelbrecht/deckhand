import { SetMetadata } from '@nestjs/common';

/** Reflector key marking a route as exempt from the global auth guard. */
export const IS_PUBLIC_KEY = 'deckhand:isPublic';

/**
 * Marks a route as public (no operator session required) — the explicit
 * allow-list the global app-level auth guard honors (FR-2): `/health`, the
 * setup/login ceremonies, and `GET /auth/session`. Everything else is denied
 * unless authenticated, even behind the tunnel.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
