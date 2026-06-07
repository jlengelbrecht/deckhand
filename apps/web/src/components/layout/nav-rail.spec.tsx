import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithRouter } from '@/test/render-router';
import { NAV_ITEMS } from './nav-items';
import { NavRail } from './nav-rail';

describe('NavRail', () => {
  it('exposes all four destinations as named links', async () => {
    await renderWithRouter(<NavRail />);
    for (const item of NAV_ITEMS) {
      expect(screen.getByRole('link', { name: item.label })).toBeInTheDocument();
    }
  });

  it('marks the current destination with aria-current=page', async () => {
    await renderWithRouter(<NavRail />, { initialPath: '/decisions' });
    expect(screen.getByRole('link', { name: 'Decisions' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Portfolio' })).not.toHaveAttribute('aria-current');
  });

  it('is a labelled navigation landmark', async () => {
    await renderWithRouter(<NavRail />);
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
  });
});
