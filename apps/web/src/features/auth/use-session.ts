import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthSession } from '@deckhand/contracts';
import { getSession } from './auth-api';

/** Query key for the operator auth state — invalidate to re-fetch after auth events. */
export const SESSION_QUERY_KEY = ['auth', 'session'] as const;

/**
 * Read the current auth state via TanStack Query (AR-13). Resilient: a failed
 * query (API down / 500) resolves to a null session rather than throwing.
 * `refresh()` invalidates the cache to re-fetch after a login/logout.
 */
export function useSession(): {
  session: AuthSession | null;
  loading: boolean;
  refresh: () => void;
} {
  const queryClient = useQueryClient();
  // staleTime 0: the auth state must be re-read on every mount (it changes across
  // setup → login → logout). Query still dedupes concurrent in-flight reads.
  const query = useQuery({ queryKey: SESSION_QUERY_KEY, queryFn: getSession, staleTime: 0 });
  return {
    session: query.data ?? null,
    loading: query.isPending,
    refresh: () => {
      void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
    },
  };
}
