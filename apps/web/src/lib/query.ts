import { QueryClient } from '@tanstack/react-query';

/**
 * The shared TanStack Query client (AR-13, server state). Retries are off: the
 * route guard funnels auth failures to /login, so a failed session query means
 * "signed out", not "retry". Tests build a fresh client per render.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 },
    },
  });
}

export const queryClient = createQueryClient();
