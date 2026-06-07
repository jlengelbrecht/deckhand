import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { renderWithRouter } from '@/test/render-router';
import { AppShell } from './app-shell';

function renderShell(): Promise<unknown> {
  return renderWithRouter(
    <ThemeProvider>
      <AppShell>
        <h1>Surface content</h1>
      </AppShell>
    </ThemeProvider>,
  );
}

describe('AppShell', () => {
  it('renders the sidebar, primary nav, top bar, and the routed content', async () => {
    await renderShell();
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(
      screen.getByRole('heading', { name: 'Surface content' }),
    );
  });

  it('offers the theme toggle in the top bar', async () => {
    await renderShell();
    expect(screen.getByRole('button', { name: /theme:/i })).toBeInTheDocument();
  });
});
