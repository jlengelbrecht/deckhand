import { describe, expect, it } from 'vitest';
import {
  API_SCOPES,
  apiScopeSchema,
  identityResponseSchema,
  principalKindSchema,
  tokenIssueRequestSchema,
  tokenIssuedSchema,
  tokenSummarySchema,
} from './index.js';

describe('scoped-token DTOs (Story 1.5)', () => {
  it('defines the v1 scope vocabulary', () => {
    expect(API_SCOPES).toContain('identity:read');
    expect(API_SCOPES).toContain('tokens:read');
    expect(apiScopeSchema.parse('identity:read')).toBe('identity:read');
    expect(() => apiScopeSchema.parse('sessions:write')).toThrow();
  });

  describe('tokenIssueRequest', () => {
    it('accepts a named token with a unique, non-empty scope set', () => {
      const parsed = tokenIssueRequestSchema.parse({
        name: '  agent-vm-1  ',
        scopes: ['identity:read'],
      });
      expect(parsed.name).toBe('agent-vm-1'); // trimmed
      expect(parsed.scopes).toEqual(['identity:read']);
    });

    it('rejects an empty scope set', () => {
      expect(() => tokenIssueRequestSchema.parse({ name: 'x', scopes: [] })).toThrow();
    });

    it('rejects duplicate scopes', () => {
      expect(() =>
        tokenIssueRequestSchema.parse({ name: 'x', scopes: ['identity:read', 'identity:read'] }),
      ).toThrow();
    });

    it('rejects an unknown scope', () => {
      expect(() => tokenIssueRequestSchema.parse({ name: 'x', scopes: ['bogus'] })).toThrow();
    });

    it('rejects an empty or over-long name', () => {
      expect(() => tokenIssueRequestSchema.parse({ name: '', scopes: ['identity:read'] })).toThrow();
      expect(() =>
        tokenIssueRequestSchema.parse({ name: 'a'.repeat(101), scopes: ['identity:read'] }),
      ).toThrow();
    });
  });

  it('issued response carries the one-time plaintext token + ISO createdAt', () => {
    const parsed = tokenIssuedSchema.parse({
      id: 'tok_01JABCDEFGHJKMNPQRSTVWXYZ0',
      name: 'agent',
      scopes: ['identity:read'],
      token: 'dk_abc123',
      createdAt: '2026-06-07T12:00:00Z',
    });
    expect(parsed.token).toBe('dk_abc123');
  });

  it('summary allows null lastUsedAt/revokedAt and has no secret field', () => {
    const parsed = tokenSummarySchema.parse({
      id: 'tok_01JABCDEFGHJKMNPQRSTVWXYZ0',
      name: 'agent',
      scopes: ['identity:read'],
      createdAt: '2026-06-07T12:00:00Z',
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(parsed.revokedAt).toBeNull();
    expect('token' in parsed).toBe(false);
    expect('tokenHash' in parsed).toBe(false);
  });

  describe('identityResponse', () => {
    it('accepts a scoped-token principal with its explicit scope set', () => {
      const parsed = identityResponseSchema.parse({
        principalKind: 'scoped-token',
        operatorId: 'op_01JABCDEFGHJKMNPQRSTVWXYZ0',
        scopes: ['identity:read'],
        tokenId: 'tok_01JABCDEFGHJKMNPQRSTVWXYZ0',
      });
      expect(parsed.principalKind).toBe('scoped-token');
    });

    it('accepts an operator-session principal with full authority + null tokenId', () => {
      const parsed = identityResponseSchema.parse({
        principalKind: 'operator-session',
        operatorId: 'op_01JABCDEFGHJKMNPQRSTVWXYZ0',
        scopes: ['*'],
        tokenId: null,
      });
      expect(parsed.tokenId).toBeNull();
    });

    it('rejects an unknown principal kind', () => {
      expect(principalKindSchema.safeParse('api-key').success).toBe(false);
    });
  });
});
