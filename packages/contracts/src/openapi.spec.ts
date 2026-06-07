import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument, serializeOpenApiDocument } from './openapi.js';

function at(obj: unknown, ...path: Array<string | number>): unknown {
  return path.reduce<unknown>(
    (acc, key) =>
      acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined,
    obj,
  );
}

describe('Zod -> OpenAPI pipeline', () => {
  it('produces an OpenAPI 3.1 document with component schemas from the registry', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'openapi')).toBe('3.1.0');
    expect(at(doc, 'components', 'schemas', 'Health')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'ProblemDetails')).toBeDefined();
    expect(at(doc, 'paths', '/health', 'get', 'operationId')).toBe('getHealth');
  });

  it('registers the auth wire DTOs (Story 1.4)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'components', 'schemas', 'AuthSession')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'SetupBeginRequest')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'TotpVerifyRequest')).toBeDefined();
  });

  it('registers the scoped-token + identity DTOs (Story 1.5)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'components', 'schemas', 'TokenIssueRequest')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'TokenIssued')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'TokenSummary')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'IdentityResponse')).toBeDefined();
  });

  it('exposes the versioned Secure API paths (Story 1.5)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'paths', '/api/v1/tokens', 'post', 'operationId')).toBe('issueToken');
    expect(at(doc, 'paths', '/api/v1/tokens', 'get', 'operationId')).toBe('listTokens');
    expect(at(doc, 'paths', '/api/v1/tokens/{tokenId}', 'delete', 'operationId')).toBe(
      'revokeToken',
    );
    expect(at(doc, 'paths', '/api/v1/identity', 'get', 'operationId')).toBe('getIdentity');
    // The web client also drives the auth surface — it must be in the contract.
    expect(at(doc, 'paths', '/auth/session', 'get', 'operationId')).toBe('getAuthSession');
  });

  it('declares both security schemes and applies them (Story 1.5)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'components', 'securitySchemes', 'operatorSession', 'in')).toBe('cookie');
    expect(at(doc, 'components', 'securitySchemes', 'scopedToken', 'scheme')).toBe('bearer');
    // Token management is operator-only; identity accepts either credential.
    expect(at(doc, 'paths', '/api/v1/tokens', 'post', 'security')).toEqual([{ operatorSession: [] }]);
    expect(at(doc, 'paths', '/api/v1/identity', 'get', 'security')).toEqual([
      { operatorSession: [] },
      { scopedToken: [] },
    ]);
    // Health stays public (no security requirement).
    expect(at(doc, 'paths', '/health', 'get', 'security')).toBeUndefined();
  });

  it('registers the host/project registry DTOs (Story 1.6)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'components', 'schemas', 'HostCreateRequest')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'HostSummary')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'ProjectCreateRequest')).toBeDefined();
    expect(at(doc, 'components', 'schemas', 'ProjectSummary')).toBeDefined();
  });

  it('exposes the registry paths under dual auth (Story 1.6)', () => {
    const doc = buildOpenApiDocument();
    expect(at(doc, 'paths', '/api/v1/hosts', 'post', 'operationId')).toBe('createHost');
    expect(at(doc, 'paths', '/api/v1/hosts', 'get', 'operationId')).toBe('listHosts');
    expect(at(doc, 'paths', '/api/v1/hosts/{hostId}', 'delete', 'operationId')).toBe('deleteHost');
    expect(at(doc, 'paths', '/api/v1/projects', 'post', 'operationId')).toBe('createProject');
    expect(at(doc, 'paths', '/api/v1/projects/{projectId}', 'get', 'operationId')).toBe('getProject');
    // Registry is dual-auth (operator session OR scoped token) and declares its refusals.
    expect(at(doc, 'paths', '/api/v1/hosts', 'post', 'security')).toEqual([
      { operatorSession: [] },
      { scopedToken: [] },
    ]);
    expect(at(doc, 'paths', '/api/v1/projects', 'post', 'responses', '400')).toBeDefined();
    expect(at(doc, 'paths', '/api/v1/hosts/{hostId}', 'delete', 'responses', '409')).toBeDefined();
  });

  it('serializes deterministically (byte-stable across runs)', () => {
    const a = serializeOpenApiDocument(buildOpenApiDocument());
    const b = serializeOpenApiDocument(buildOpenApiDocument());
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
  });
});
