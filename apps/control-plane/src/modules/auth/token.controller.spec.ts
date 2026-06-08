import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { TokenIssued, TokenSummary } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
import type { ApiTokenService } from './api-token.service.js';
import { TokenController } from './token.controller.js';

const operator: Principal = {
  kind: 'operator-session',
  operatorId: 'op_1',
  scopes: [],
  tokenId: null,
};

describe('TokenController', () => {
  it('issues a token for the calling operator and returns the one-time secret', async () => {
    const issued: TokenIssued = {
      id: 'tok_1',
      name: 'agent',
      scopes: ['identity:read'],
      token: 'dk_secret',
      createdAt: '2026-06-07T12:00:00Z',
    };
    const svc = { issue: vi.fn(() => Promise.resolve(issued)) } as unknown as ApiTokenService;
    const controller = new TokenController(svc);
    const result = await controller.issue({ name: 'agent', scopes: ['identity:read'] }, operator);
    expect(svc.issue).toHaveBeenCalledWith('op_1', 'agent', ['identity:read']);
    expect(result.token).toBe('dk_secret');
  });

  it('lists the operator tokens (metadata only)', async () => {
    const summaries: TokenSummary[] = [
      {
        id: 'tok_1',
        name: 'agent',
        scopes: ['identity:read'],
        createdAt: '2026-06-07T12:00:00Z',
        lastUsedAt: null,
        revokedAt: null,
      },
    ];
    const svc = { list: vi.fn(() => Promise.resolve(summaries)) } as unknown as ApiTokenService;
    const controller = new TokenController(svc);
    expect(await controller.list(operator)).toBe(summaries);
    expect(svc.list).toHaveBeenCalledWith('op_1');
  });

  it('revokes a token (204) when it exists', async () => {
    const svc = { revoke: vi.fn(() => Promise.resolve(true)) } as unknown as ApiTokenService;
    const controller = new TokenController(svc);
    await expect(controller.revoke('tok_1', operator)).resolves.toBeUndefined();
    expect(svc.revoke).toHaveBeenCalledWith('tok_1', 'op_1');
  });

  it('404s when revoking a token that does not exist / is already revoked', async () => {
    const svc = { revoke: vi.fn(() => Promise.resolve(false)) } as unknown as ApiTokenService;
    const controller = new TokenController(svc);
    await expect(controller.revoke('tok_missing', operator)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
