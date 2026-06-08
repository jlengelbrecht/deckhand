import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionApprovalSummary } from '@deckhand/contracts';
import { SESSIONS_QUERY_KEY } from '@/features/sessions/use-sessions';
import { getPendingApprovals, resolveApproval, type ResolveApprovalArgs } from './co-pilot-api';

export const approvalsQueryKey = (sessionId: string) => ['approvals', sessionId] as const;

// Stable empty reference so consumers' effects don't refire every render while
// the query is loading (a fresh `[]` each render would loop a [deps]-gated effect).
const EMPTY: SessionApprovalSummary[] = [];

/**
 * Pending hook-gate approvals for a session (server state, AR-13). Fetched on
 * mount so a reload re-surfaces an in-flight gate (UX-DR20); live additions ride
 * the `session.approval.requested` WS event handled in the gate component.
 */
export function usePendingApprovals(sessionId: string): {
  approvals: SessionApprovalSummary[];
  loading: boolean;
} {
  const query = useQuery({
    queryKey: approvalsQueryKey(sessionId),
    queryFn: () => getPendingApprovals(sessionId),
    staleTime: 30_000,
  });
  return { approvals: query.data ?? EMPTY, loading: query.isPending };
}

/**
 * Resolve a hook-gate (approve/deny, optionally always-allow). Optimistic — the
 * caller clears the prompt immediately; on settle it invalidates the pending +
 * session lists so the tile + prompt reconcile on the authoritative event.
 */
export function useResolveApproval(sessionId: string): {
  resolve: (args: Omit<ResolveApprovalArgs, 'sessionId'>) => Promise<SessionApprovalSummary>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: resolveApproval,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: approvalsQueryKey(sessionId) });
      void qc.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
    },
  });
  return {
    resolve: (args) => m.mutateAsync({ ...args, sessionId }),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}
