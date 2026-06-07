import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { Principal } from '../../common/principal.js';
import { IdentityController } from './identity.controller.js';

describe('IdentityController', () => {
  const controller = new IdentityController();

  it('reflects a scoped-token principal with its explicit scope set', () => {
    const principal: Principal = {
      kind: 'scoped-token',
      operatorId: 'op_1',
      scopes: ['identity:read'],
      tokenId: 'tok_1',
    };
    expect(controller.getIdentity(principal)).toEqual({
      principalKind: 'scoped-token',
      operatorId: 'op_1',
      scopes: ['identity:read'],
      tokenId: 'tok_1',
    });
  });

  it('reports full authority (["*"]) for an operator-session principal', () => {
    const principal: Principal = {
      kind: 'operator-session',
      operatorId: 'op_1',
      scopes: [],
      tokenId: null,
    };
    expect(controller.getIdentity(principal)).toEqual({
      principalKind: 'operator-session',
      operatorId: 'op_1',
      scopes: ['*'],
      tokenId: null,
    });
  });
});
