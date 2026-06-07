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

  it('serializes deterministically (byte-stable across runs)', () => {
    const a = serializeOpenApiDocument(buildOpenApiDocument());
    const b = serializeOpenApiDocument(buildOpenApiDocument());
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
  });
});
