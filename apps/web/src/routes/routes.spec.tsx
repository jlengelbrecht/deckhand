import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { createAppRouter } from '@/router';

async function renderApp(initialPath = '/portfolio'): Promise<void> {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [initialPath] }));
  await router.load();
  render(
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>,
  );
}

describe('shell routes', () => {
  it.each([
    ['/portfolio', 'Portfolio', 'No projects yet.'],
    ['/sessions', 'Sessions', 'No active sessions.'],
    ['/decisions', 'Decisions', 'Nothing needs you right now.'],
    ['/settings', 'Settings', 'No hosts registered.'],
  ])('renders %s with its display title + empty state', async (path, title, empty) => {
    await renderApp(path);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(empty)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
  });

  it('redirects / to the Portfolio surface', async () => {
    await renderApp('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeInTheDocument();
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
});
