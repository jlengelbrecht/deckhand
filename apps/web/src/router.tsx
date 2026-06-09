import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useNavigate,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import type { AuthSession } from '@deckhand/contracts';
import { EmptyState } from '@/components/empty-state';
import { AppShell } from '@/components/layout/app-shell';
import { Surface } from '@/components/layout/surface';
import { RealtimeProvider } from '@/lib/realtime/realtime-context';
import { getSession } from '@/features/auth/auth-api';
import { DecisionsRoute } from '@/routes/decisions';
import { LoginRoute } from '@/routes/login';
import { PortfolioRoute } from '@/routes/portfolio';
import { SessionsRoute } from '@/routes/sessions';
import { SessionTerminalRoute } from '@/routes/session-terminal';
import { SettingsRoute } from '@/routes/settings';
import { SetupRoute } from '@/routes/setup';

// Resolve the session for route guards; on failure (API down / 500) fall back to
// "unauthenticated" so navigation funnels safely to /login instead of throwing
// inside beforeLoad (which has no error boundary). The login screen surfaces the
// real error when the operator tries to act.
async function guardSession(): Promise<AuthSession> {
  try {
    return await getSession();
  } catch {
    return { authenticated: false, setupRequired: false, operator: null };
  }
}

// Code-based routing (the documented fallback to file-based + the router-plugin):
// it avoids a generated route tree and keeps unit tests simple, while still
// giving type-safe `<Link>`s via the Register augmentation below.
//
// The root renders only the Outlet — the auth screens (/login, /setup) are
// shell-less. The authenticated surfaces live under a pathless layout route that
// renders the AppShell and gates entry on a valid operator session (FR-2). The
// gate runs server-side via GET /auth/session, so it holds even behind the
// tunnel.
const rootRoute = createRootRoute({ component: () => <Outlet /> });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/portfolio', replace: true });
  },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: async () => {
    const session = await guardSession();
    if (session.setupRequired) throw redirect({ to: '/setup', replace: true });
    if (session.authenticated) throw redirect({ to: '/portfolio', replace: true });
  },
  component: LoginRoute,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  beforeLoad: async () => {
    const session = await guardSession();
    if (!session.setupRequired) {
      throw redirect({ to: session.authenticated ? '/portfolio' : '/login', replace: true });
    }
  },
  component: SetupRoute,
});

// Pathless authenticated layout: renders the shell and gates all child surfaces.
const authedLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authenticated',
  beforeLoad: async () => {
    const session = await guardSession();
    if (session.setupRequired) throw redirect({ to: '/setup', replace: true });
    if (!session.authenticated) throw redirect({ to: '/login', replace: true });
  },
  // Mount the single browser WS client for the authenticated app (Story 2.3) so
  // live status + the reconnect strip span every surface.
  component: () => (
    <RealtimeProvider>
      <AppShell>
        <Outlet />
      </AppShell>
    </RealtimeProvider>
  ),
});

const portfolioRoute = createRoute({
  getParentRoute: () => authedLayoutRoute,
  path: '/portfolio',
  component: PortfolioRoute,
});
const sessionsRoute = createRoute({
  getParentRoute: () => authedLayoutRoute,
  path: '/sessions',
  component: SessionsRoute,
});
const sessionTerminalRoute = createRoute({
  getParentRoute: () => authedLayoutRoute,
  path: '/sessions/$sessionId',
  component: SessionTerminalRoute,
});
const decisionsRoute = createRoute({
  getParentRoute: () => authedLayoutRoute,
  path: '/decisions',
  component: DecisionsRoute,
});
const settingsRoute = createRoute({
  getParentRoute: () => authedLayoutRoute,
  path: '/settings',
  component: SettingsRoute,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  setupRoute,
  authedLayoutRoute.addChildren([
    portfolioRoute,
    sessionsRoute,
    sessionTerminalRoute,
    decisionsRoute,
    settingsRoute,
  ]),
]);

// Branded not-found, rendered inside the shell (root Outlet) so an unknown URL
// keeps a recovery action instead of TanStack's bare "Not Found".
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
