import 'reflect-metadata';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { ApiTokenService, ValidatedToken } from '../modules/auth/api-token.service.js';
import type { SessionService } from '../modules/auth/session.service.js';
import { AuthGuard } from './auth.guard.js';
import { SESSION_COOKIE } from './cookies.js';
import type { Principal } from './principal.js';

interface Req {
  cookies: Record<string, string>;
  headers: Record<string, string | undefined>;
  operator?: { id: string };
  principal?: Principal;
}

function context(
  cookies: Record<string, string> = {},
  headers: Record<string, string | undefined> = {},
): { ctx: ExecutionContext; req: Req } {
  const req: Req = { cookies, headers };
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

const reflector = (isPublic: boolean): Reflector =>
  ({ getAllAndOverride: () => isPublic }) as unknown as Reflector;

const sessions = (result: { operatorId: string } | null): SessionService =>
  ({ validate: vi.fn(() => Promise.resolve(result)) }) as unknown as SessionService;

const tokens = (result: ValidatedToken | null): ApiTokenService =>
  ({ validate: vi.fn(() => Promise.resolve(result)) }) as unknown as ApiTokenService;

describe('AuthGuard', () => {
  it('allows @Public() routes without any credential', async () => {
    const guard = new AuthGuard(reflector(true), sessions(null), tokens(null));
    const { ctx } = context();
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('denies a protected route with no credential', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null), tokens(null));
    const { ctx } = context();
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('denies a protected route when the session is invalid/expired/revoked', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null), tokens(null));
    const { ctx } = context({ [SESSION_COOKIE]: 'stale' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('authenticates a valid operator session → operator-session principal (full authority)', async () => {
    const guard = new AuthGuard(reflector(false), sessions({ operatorId: 'op_1' }), tokens(null));
    const { ctx, req } = context({ [SESSION_COOKIE]: 'good' });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req.operator).toEqual({ id: 'op_1' });
    expect(req.principal).toEqual({
      kind: 'operator-session',
      operatorId: 'op_1',
      scopes: [],
      tokenId: null,
    });
  });

  it('authenticates a valid Bearer token → scoped-token principal with its scope set', async () => {
    const guard = new AuthGuard(
      reflector(false),
      sessions(null),
      tokens({ operatorId: 'op_1', scopes: ['identity:read'], tokenId: 'tok_1' }),
    );
    const { ctx, req } = context({}, { authorization: 'Bearer dk_secret' });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req.principal).toEqual({
      kind: 'scoped-token',
      operatorId: 'op_1',
      scopes: ['identity:read'],
      tokenId: 'tok_1',
    });
  });

  it('denies a revoked/unknown Bearer token (validate → null)', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null), tokens(null));
    const { ctx } = context({}, { authorization: 'Bearer dk_revoked' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('ignores a non-Bearer Authorization header', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null), tokens(null));
    const { ctx } = context({}, { authorization: 'Basic abc' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
