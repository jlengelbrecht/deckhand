// Zod -> OpenAPI 3.1 pipeline (AR-1, AR-4, AC2/AC4). The Zod schemas in
// ./api are the single source of truth; this module derives the OpenAPI
// document from them. The committed `openapi.json` is regenerated and diffed in
// CI (see scripts/check-drift.ts) — any drift fails the build.
import { z } from 'zod';
import { apiSchemas } from './api/index.js';

export const OPENAPI_FILENAME = 'openapi.json';

/** Build the OpenAPI 3.1 document from the Zod schema registry. */
export function buildOpenApiDocument(): Record<string, unknown> {
  const schemas: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(apiSchemas)) {
    // draft-2020-12 is the JSON Schema dialect OpenAPI 3.1 uses.
    schemas[name] = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Deckhand Secure API',
      version: '0.1.0',
      description: 'Unified Secure API surface (FR-9). Generated from packages/contracts Zod schemas.',
    },
    paths: {
      '/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Liveness/readiness probe',
          responses: {
            '200': {
              description: 'Service health',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Health' } },
              },
            },
          },
        },
      },
    },
    components: { schemas },
  };
}

/** Recursively sort object keys so serialization is byte-stable across runs. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON serialization of the OpenAPI document (trailing newline). */
export function serializeOpenApiDocument(doc: Record<string, unknown>): string {
  return `${JSON.stringify(sortKeys(doc), null, 2)}\n`;
}
