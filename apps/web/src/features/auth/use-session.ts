import { useCallback, useEffect, useState } from 'react';
import type { AuthSession } from '@deckhand/contracts';
import { getSession } from './auth-api';

/**
 * Fetch the current auth state; resilient (errors → null session). State is only
 * set from the async resolution (not synchronously in the effect body) to keep
 * the react-hooks `set-state-in-effect` rule satisfied. `refresh()` re-fetches.
 */
export function useSession(): {
  session: AuthSession | null;
  loading: boolean;
  refresh: () => void;
} {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);

  const refresh = useCallback(() => setReloadToken((token) => token + 1), []);

  useEffect(() => {
    let active = true;
    getSession()
      .then((next) => {
        if (active) setSession(next);
      })
      .catch(() => {
        if (active) setSession(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  return { session, loading, refresh };
}
