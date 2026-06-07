import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithRouter } from '@/test/render-router';
import { ModalStackProvider } from './modal-stack';
import { MobileNav } from './mobile-nav';

function renderMobileNav(): Promise<unknown> {
  return renderWithRouter(
    <ModalStackProvider>
      <MobileNav />
    </ModalStackProvider>,
  );
}

describe('MobileNav (sm Sheet)', () => {
  it('opens the nav Sheet from the hamburger and shows all destinations', async () => {
    const user = userEvent.setup();
    await renderMobileNav();
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    for (const label of ['Portfolio', 'Sessions', 'Decisions', 'Settings']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
  });

  it('closes the Sheet on Escape (AC4 — Esc closes the topmost layer)', async () => {
    const user = userEvent.setup();
    await renderMobileNav();
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
