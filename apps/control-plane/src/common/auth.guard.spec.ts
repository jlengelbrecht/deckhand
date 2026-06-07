import 'reflect-metadata';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { SessionService } from '../modules/auth/session.service.js';
import { AuthGuard } from './auth.guard.js';
import { SESSION_COOKIE } from './cookies.js';

function context(cookies: Record<string, string> = {}): { ctx: ExecutionContext; req: { cookies: Record<string, string>; operator?: { id: string } } } {
  const req: { cookies: Record<string, string>; operator?: { id: string } } = { cookies };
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

describe('AuthGuard', () => {
  it('allows @Public() routes without a session', async () => {
    const guard = new AuthGuard(reflector(true), sessions(null));
    const { ctx } = context();
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('denies a protected route with no session cookie', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null));
    const { ctx } = context();
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('denies a protected route when the session is invalid/expired/revoked', async () => {
    const guard = new AuthGuard(reflector(false), sessions(null));
    const { ctx } = context({ [SESSION_COOKIE]: 'stale' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows a valid session and attaches the operator to the request', async () => {
    const guard = new AuthGuard(reflector(false), sessions({ operatorId: 'op_1' }));
    const { ctx, req } = context({ [SESSION_COOKIE]: 'good' });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req.operator).toEqual({ id: 'op_1' });
  });
});
