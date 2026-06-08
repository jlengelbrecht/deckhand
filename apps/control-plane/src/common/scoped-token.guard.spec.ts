import 'reflect-metadata';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { Principal } from './principal.js';
import { ScopedTokenGuard } from './scoped-token.guard.js';
import { OPERATOR_ONLY_KEY, REQUIRED_SCOPES_KEY } from './scopes.decorator.js';

function context(principal?: Principal): ExecutionContext {
  const req = { principal };
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

/** Reflector that returns the configured metadata by key. */
function reflector(meta: { scopes?: string[]; operatorOnly?: boolean }): Reflector {
  return {
    getAllAndOverride: (key: string) =>
      key === REQUIRED_SCOPES_KEY
        ? meta.scopes
        : key === OPERATOR_ONLY_KEY
          ? meta.operatorOnly
          : undefined,
  } as unknown as Reflector;
}

const operatorSession: Principal = {
  kind: 'operator-session',
  operatorId: 'op_1',
  scopes: [],
  tokenId: null,
};
const tokenWith = (scopes: Principal['scopes']): Principal => ({
  kind: 'scoped-token',
  operatorId: 'op_1',
  scopes,
  tokenId: 'tok_1',
});

describe('ScopedTokenGuard', () => {
  it('passes a route with no scope/operator constraint (e.g. @Public)', () => {
    const guard = new ScopedTokenGuard(reflector({}));
    expect(guard.canActivate(context())).toBe(true);
  });

  it('lets an operator session satisfy any scope requirement', () => {
    const guard = new ScopedTokenGuard(reflector({ scopes: ['identity:read'] }));
    expect(guard.canActivate(context(operatorSession))).toBe(true);
  });

  it('allows a token that holds the required scope', () => {
    const guard = new ScopedTokenGuard(reflector({ scopes: ['identity:read'] }));
    expect(guard.canActivate(context(tokenWith(['identity:read'])))).toBe(true);
  });

  it('rejects a token missing the required scope (out-of-scope, AC2)', () => {
    const guard = new ScopedTokenGuard(reflector({ scopes: ['identity:read'] }));
    expect(() => guard.canActivate(context(tokenWith(['tokens:read'])))).toThrow(ForbiddenException);
  });

  it('rejects a token on an @OperatorOnly() route even with scopes', () => {
    const guard = new ScopedTokenGuard(reflector({ operatorOnly: true }));
    expect(() => guard.canActivate(context(tokenWith(['identity:read'])))).toThrow(
      ForbiddenException,
    );
  });

  it('lets the operator session through an @OperatorOnly() route', () => {
    const guard = new ScopedTokenGuard(reflector({ operatorOnly: true }));
    expect(guard.canActivate(context(operatorSession))).toBe(true);
  });

  it('denies a constrained route with no principal (defensive)', () => {
    const guard = new ScopedTokenGuard(reflector({ scopes: ['identity:read'] }));
    expect(() => guard.canActivate(context())).toThrow(ForbiddenException);
  });
});
