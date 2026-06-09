import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { createQueryClient } from '@/lib/query';
import { createAppRouter } from '@/router';

// The shell is gated behind a valid operator session (Story 1.4). Mock the auth
// state as authenticated + setup-complete so these surface tests exercise the
// shell rather than the auth gate (the gate is covered in auth specs/e2e).
vi.mock('@/features/auth/auth-api', () => ({
  getSession: () =>
    Promise.resolve({ authenticated: true, setupRequired: false, operator: { id: 'op_1', email: 'op@example.com' } }),
  logout: () => Promise.resolve(),
}));

// Settings is the registry (Story 1.6) — it fetches hosts/projects. Mock the
// data layer as empty so the surface shows its onboarding empty state.
vi.mock('@/features/registry/registry-api', () => ({
  getHosts: () => Promise.resolve([]),
  getProjects: () => Promise.resolve([]),
}));

// Sessions (Story 2.3) fetches the session list. Mock it empty so the surface
// shows its empty state.
vi.mock('@/features/sessions/sessions-api', () => ({
  getSessions: () => Promise.resolve([]),
  getSession: () => Promise.resolve(null),
  terminateSession: () => Promise.resolve(),
}));

async function renderApp(initialPath = '/portfolio'): Promise<void> {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [initialPath] }));
  await router.load();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('shell routes', () => {
  it.each([
    ['/portfolio', 'Portfolio', 'No projects yet.'],
    ['/sessions', 'Sessions', 'No sessions running.'],
    ['/decisions', 'Decisions', 'Nothing needs you right now.'],
    ['/settings', 'Settings', 'No hosts registered yet.'],
  ])('renders %s with its display title + empty state', async (path, title, empty) => {
    await renderApp(path);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    // Settings resolves its empty state asynchronously (it fetches the registry).
    expect(await screen.findByText(empty)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
  });

  it('redirects / to the Portfolio surface', async () => {
    await renderApp('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeInTheDocument();
  });

  it('renders the terminal surface at /sessions/$sessionId (Story 2.4)', async () => {
    await renderApp('/sessions/ses_01JABCDEFGHJKMNPQRSTVWXYZ0');
    expect(screen.getByRole('heading', { level: 1, name: 'Terminal' })).toBeInTheDocument();
    expect(screen.getByRole('application', { name: 'Session terminal' })).toBeInTheDocument();
  });

  it('navigates between surfaces via the nav rail', async () => {
    const user = userEvent.setup();
    await renderApp('/portfolio');
    await user.click(screen.getByRole('link', { name: 'Decisions' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Decisions' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Nothing needs you right now.')).toBeInTheDocument();
  });

  it('Portfolio onboarding "Register a host" routes to Settings (CTA was inert)', async () => {
    const user = userEvent.setup();
    await renderApp('/portfolio');
    await user.click(screen.getByRole('button', { name: 'Register a host' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });
});
