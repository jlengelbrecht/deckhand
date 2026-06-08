import type { SessionApprovalSummary } from '@deckhand/contracts';
import { api } from '@/lib/api/client';

// Co-pilot hook-gate approvals over the generated Secure API client (FR-13 /
// AR-17; Story 2.5). Types come from the OpenAPI contract; RFC 9457 problem
// details surface as the thrown message (mirrors sessions-api `unwrap`).

interface ProblemLike {
  detail?: string;
  title?: string;
}

async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok || error !== undefined) {
    const problem = error as ProblemLike | undefined;
    throw new Error(problem?.detail ?? problem?.title ?? response.statusText);
  }
  return data as T;
}

export const getPendingApprovals = (sessionId: string): Promise<SessionApprovalSummary[]> =>
  unwrap<SessionApprovalSummary[]>(
    api.GET('/api/v1/sessions/{sessionId}/approvals', {
      params: { path: { sessionId }, query: { status: 'pending' } },
    }),
  );

export interface ResolveApprovalArgs {
  sessionId: string;
  approvalId: string;
  decision: 'approve' | 'deny';
  scope: 'once' | 'always';
}

export const resolveApproval = ({
  sessionId,
  approvalId,
  decision,
  scope,
}: ResolveApprovalArgs): Promise<SessionApprovalSummary> =>
  unwrap<SessionApprovalSummary>(
    api.POST('/api/v1/sessions/{sessionId}/approvals/{approvalId}', {
      params: { path: { sessionId, approvalId } },
      body: { decision, scope },
    }),
  );
