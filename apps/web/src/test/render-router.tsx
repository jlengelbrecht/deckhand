import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { createQueryClient } from '@/lib/query';

const NAV_PATHS = [
  '/portfolio',
  '/sessions',
  '/sessions/$sessionId',
  '/decisions',
  '/settings',
] as const;

// Test helper: mounts arbitrary UI inside a real memory router whose tree knows
// the four shell paths, so <Link>s resolve and active state works. Returns once
// the router has loaded so content is queryable synchronously after `await`.
export async function renderWithRouter(
  ui: ReactNode,
  { initialPath = '/portfolio' }: { initialPath?: string } = {},
): Promise<ReturnType<typeof render>> {
  const rootRoute = createRootRoute({ component: () => <>{ui}</> });
  const children = NAV_PATHS.map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  const routeTree = rootRoute.addChildren(children);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
