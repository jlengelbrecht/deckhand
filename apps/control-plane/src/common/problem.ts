import type { ProblemDetails } from '@deckhand/contracts';

/**
 * Build an RFC 9457 problem-details body (AR-4). Used inline as NestJS exception
 * payloads until the global problem-details exception filter lands in Story 1.5
 * (`common/problem-details.filter.ts`). Leaks no internals.
 */
export function problem(status: number, title: string, detail?: string): ProblemDetails {
  return { type: 'about:blank', title, status, ...(detail ? { detail } : {}) };
}
