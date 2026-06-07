import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { EmptyState } from './empty-state';

describe('EmptyState (UX-DR13)', () => {
  it('shows one Deckhand sentence in the display-sm role', () => {
    render(<EmptyState title="No projects yet." />);
    const sentence = screen.getByText('No projects yet.');
    expect(sentence).toBeInTheDocument();
    expect(sentence).toHaveClass('text-display-sm');
  });

  it('renders exactly one primary action when given one', () => {
    render(<EmptyState title="No projects yet." action={{ label: 'Register a host' }} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Register a host' })).toBeInTheDocument();
  });

  it('renders no action button when none is provided', () => {
    render(<EmptyState title="Nothing here." />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('fires the action handler on click', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    let clicked = 0;
    render(
      <EmptyState title="No projects yet." action={{ label: 'Register a host', onClick: () => (clicked += 1) }} />,
    );
    await user.click(screen.getByRole('button', { name: 'Register a host' }));
    expect(clicked).toBe(1);
  });

  it('has no accessibility violations', async () => {
    const { container } = render(
      <EmptyState title="No projects yet." action={{ label: 'Register a host' }} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
