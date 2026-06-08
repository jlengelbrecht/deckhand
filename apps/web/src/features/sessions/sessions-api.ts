import type { SessionSummary } from '@deckhand/contracts';
import { api } from '@/lib/api/client';

// Session control over the generated Secure API client (FR-6, Story 2.3): types
// come from the OpenAPI contract, transport is openapi-fetch. Mirrors the
// registry feature's `unwrap` so RFC 9457 problem details surface as the thrown
// message.

interface ProblemLike {
  detail?: string;
  title?: string;
}

async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok || error !== undefined) {
    const problem = error as ProblemLike | undefined;
    throw new Error(problem?.detail ?? problem?.title ?? response.statusText);
  }
  return data as T;
}

export const getSessions = (): Promise<SessionSummary[]> =>
  unwrap<SessionSummary[]>(api.GET('/api/v1/sessions'));

export const getSession = (sessionId: string): Promise<SessionSummary> =>
  unwrap<SessionSummary>(
    api.GET('/api/v1/sessions/{sessionId}', { params: { path: { sessionId } } }),
  );

export const terminateSession = (sessionId: string): Promise<void> =>
  unwrap(api.DELETE('/api/v1/sessions/{sessionId}', { params: { path: { sessionId } } }));
