// REST API DTOs as Zod schemas (AR-1, AR-4). These feed three consumers from
// one definition: request/response validation (NestJS Zod pipe, Story 1.5),
// generated TS client types, and the OpenAPI 3.1 surface (see ../openapi.ts).
// Story 1.1 ships the minimal set needed to make the pipeline + drift gate real;
// the full surface lands with the Secure API (Story 1.5).
import { z } from 'zod';

/** Liveness/readiness payload for GET /health. */
export const healthSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
});
export type Health = z.infer<typeof healthSchema>;

/** RFC 9457 problem-details — the uniform error envelope across REST + WS. */
export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
});
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

/**
 * Registry of named API schemas. Each entry becomes a
 * `components.schemas.<Name>` in the generated OpenAPI document. Order here is
 * the serialization order; keep it stable.
 */
export const apiSchemas = {
  Health: healthSchema,
  ProblemDetails: problemDetailsSchema,
} as const;

export type ApiSchemaName = keyof typeof apiSchemas;
