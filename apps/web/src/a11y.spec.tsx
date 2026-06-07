import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { createQueryClient } from '@/lib/query';
import { createAppRouter } from '@/router';

// The shell is gated behind a valid operator session (Story 1.4); mock it as
// authenticated so the shell renders for the a11y audit.
vi.mock('@/features/auth/auth-api', () => ({
  getSession: () =>
    Promise.resolve({ authenticated: true, setupRequired: false, operator: { id: 'op_1', email: 'op@example.com' } }),
  logout: () => Promise.resolve(),
}));

async function renderApp(path = '/portfolio'): Promise<HTMLElement> {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const { container } = render(
    <QueryClientProvider client={createQueryClient()}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return container;
}

const NAV = ['Portfolio', 'Sessions', 'Decisions', 'Settings'];

describe('shell accessibility floor (AC4 / UX-DR22)', () => {
  it('the app shell has no axe violations', async () => {
    const container = await renderApp();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('the open mobile nav Sheet has no axe violations', async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog');
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('Tab reaches the nav destinations in reading order', async () => {
    const user = userEvent.setup();
    await renderApp();
    const seen: string[] = [];
    await user.tab();
    for (let i = 0; i < 30 && seen.length < NAV.length; i++) {
      const el = document.activeElement;
      const name = el?.getAttribute('aria-label') ?? el?.textContent ?? '';
      if (NAV.includes(name) && !seen.includes(name)) seen.push(name);
      await user.tab();
    }
    expect(seen).toEqual(NAV);
  });

  it('nav destinations are focusable (keyboard-reachable)', async () => {
    // jsdom can't evaluate the focus-visible variant, so the *visible* ring is
    // asserted in the Playwright smoke (computed box-shadow on keyboard focus).
    // Here we prove the destination is genuinely focusable.
    await renderApp();
    const link = screen.getByRole('link', { name: 'Portfolio' });
    link.focus();
    expect(link).toHaveFocus();
  });
});
