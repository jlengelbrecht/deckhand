import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionSummary } from '@deckhand/contracts';
import { getSessions, terminateSession } from './sessions-api';

export const SESSIONS_QUERY_KEY = ['sessions', 'list'] as const;

/** Read the operator's sessions via TanStack Query (server state, AR-13). */
export function useSessions(): { sessions: SessionSummary[]; loading: boolean } {
  const query = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: getSessions, staleTime: 30_000 });
  return { sessions: query.data ?? [], loading: query.isPending };
}

/** Terminate a session; invalidates the list so the tile reflects `Terminated`. */
export function useTerminateSession(): {
  terminate: (sessionId: string) => Promise<void>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: terminateSession,
    onSuccess: () => qc.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY }),
  });
  return {
    terminate: (sessionId) => m.mutateAsync(sessionId),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}
