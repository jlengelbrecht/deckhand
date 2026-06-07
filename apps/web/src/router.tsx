import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useNavigate,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import { EmptyState } from '@/components/empty-state';
import { AppShell } from '@/components/layout/app-shell';
import { Surface } from '@/components/layout/surface';
import { DecisionsRoute } from '@/routes/decisions';
import { PortfolioRoute } from '@/routes/portfolio';
import { SessionsRoute } from '@/routes/sessions';
import { SettingsRoute } from '@/routes/settings';

// Code-based routing (the story's documented fallback to file-based + the
// router-plugin): it avoids a generated route tree and keeps unit tests simple,
// while still giving type-safe `<Link>`s via the Register augmentation below.
const rootRoute = createRootRoute({
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});

// `/` redirects to the Portfolio surface (the operator's home). `replace` keeps
// `/` out of history so Back from Portfolio doesn't bounce through the redirect.
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/portfolio', replace: true });
  },
});

const portfolioRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portfolio',
  component: PortfolioRoute,
});
const sessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions',
  component: SessionsRoute,
});
const decisionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/decisions',
  component: DecisionsRoute,
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsRoute,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  portfolioRoute,
  sessionsRoute,
  decisionsRoute,
  settingsRoute,
]);

// Branded not-found, rendered inside the shell (root Outlet) so an unknown URL
// keeps the nav + a recovery action instead of TanStack's bare "Not Found".
function NotFound(): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <Surface title="Not found">
      <EmptyState
        title="That page doesn't exist."
        action={{ label: 'Back to Portfolio', onClick: () => void navigate({ to: '/portfolio' }) }}
      />
    </Surface>
  );
}

/** Build a fresh router (used by tests with a memory history). The return type
 * is inferred (NOT annotated) so the route-tree types survive into `Register`,
 * keeping `<Link to>` type-safe. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    defaultNotFoundComponent: NotFound,
    ...(history ? { history } : {}),
  });
}

export const router = createAppRouter();

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
