import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostSummary, ProjectSummary } from '@deckhand/contracts';
import { createQueryClient } from '@/lib/query';
import { RegistryView } from './registry-view';
import { ReachabilityPill } from './reachability-pill';
import * as api from './registry-api';

vi.mock('./registry-api');

const host: HostSummary = {
  id: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
  name: 'dev-vm-1',
  address: '10.0.0.5',
  reachability: 'unknown',
  agentId: null,
  lastSeenAt: null,
  remoteDesktopType: null,
  createdAt: '2026-06-07T12:00:00Z',
  updatedAt: '2026-06-07T12:00:00Z',
};
const project: ProjectSummary = {
  id: 'prj_01JABCDEFGHJKMNPQRSTVWXYZ0',
  name: 'glycemicgpt',
  repoUrl: 'https://github.com/u/repo.git',
  framework: 'bmad',
  hostIds: [host.id],
  createdAt: '2026-06-07T12:00:00Z',
  updatedAt: '2026-06-07T12:00:00Z',
};

function renderView(): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RegistryView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.getHosts).mockResolvedValue([]);
  vi.mocked(api.getProjects).mockResolvedValue([]);
});
afterEach(() => vi.clearAllMocks());

describe('RegistryView (Story 1.6)', () => {
  it('shows the host onboarding empty state when nothing is registered (AC4)', async () => {
    renderView();
    expect(await screen.findByText('No hosts registered yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /register a host/i })).toBeInTheDocument();
  });

  it('opens the register-host form and validates required fields (calm voice)', async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', { name: /register a host/i }));
    // submit empty → constraint stated plainly
    await user.click(screen.getByRole('button', { name: 'Register host' }));
    expect(await screen.findByText('Host name is required.')).toBeInTheDocument();
  });

  it('registers a host then surfaces it with a reachability label (AC1)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createHost).mockResolvedValue(host);
    // After creation the hosts query is invalidated → return the host.
    vi.mocked(api.getHosts).mockResolvedValueOnce([]).mockResolvedValue([host]);
    renderView();
    await user.click(await screen.findByRole('button', { name: /register a host/i }));
    await user.type(screen.getByLabelText('Host name'), 'dev-vm-1');
    await user.type(screen.getByLabelText('Address'), '10.0.0.5');
    await user.click(screen.getByRole('button', { name: 'Register host' }));

    expect(await screen.findByText('dev-vm-1')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument(); // reachability label, not colour-only
    expect(screen.getByText(host.id)).toBeInTheDocument(); // id in mono
  });

  it('shows the project onboarding empty state once a host exists (AC4)', async () => {
    vi.mocked(api.getHosts).mockResolvedValue([host]);
    renderView();
    expect(await screen.findByText('No projects yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /bind a project/i })).toBeInTheDocument();
  });

  it('surfaces a server refusal verbatim when binding fails (AC3)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getHosts).mockResolvedValue([host]);
    vi.mocked(api.createProject).mockRejectedValue(
      new Error('Project references a host that is not registered: host_ghost.'),
    );
    renderView();
    await user.click(await screen.findByRole('button', { name: /bind a project/i }));
    await user.type(screen.getByLabelText('Project name'), 'app');
    await user.type(screen.getByLabelText('Repository URL'), 'https://github.com/u/repo.git');
    await user.click(screen.getByLabelText(/dev-vm-1/));
    await user.click(screen.getByRole('button', { name: 'Bind project' }));

    expect(
      await screen.findByText('Project references a host that is not registered: host_ghost.'),
    ).toBeInTheDocument();
  });

  it('renders a populated registry with no axe violations (AC4 / UX-DR22)', async () => {
    vi.mocked(api.getHosts).mockResolvedValue([host]);
    vi.mocked(api.getProjects).mockResolvedValue([project]);
    const { container } = renderView();
    await screen.findByText('glycemicgpt');
    await waitFor(async () => expect(await axe(container)).toHaveNoViolations());
  });

  it('surfaces a delete refusal verbatim and never silently no-ops (AC3)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getHosts).mockResolvedValue([host]);
    vi.mocked(api.deleteHost).mockRejectedValue(
      new Error('Host is bound to one or more projects; unbind them first.'),
    );
    renderView();
    await user.click(await screen.findByRole('button', { name: 'Remove' }));

    expect(
      await screen.findByText('Host is bound to one or more projects; unbind them first.'),
    ).toBeInTheDocument();
  });
});

describe('ReachabilityPill (UX-DR22 — text label, never colour-only)', () => {
  it('renders a text label for each known reachability state', () => {
    const { rerender } = render(<ReachabilityPill reachability="unknown" />);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    rerender(<ReachabilityPill reachability="reachable" />);
    expect(screen.getByText('Reachable')).toBeInTheDocument();
    rerender(<ReachabilityPill reachability="unreachable" />);
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
  });

  it('falls back to a text label for an out-of-vocabulary value (no blank pill)', () => {
    // openapi-fetch does not validate responses at runtime, so an older web build
    // can receive a reachability value it does not know — it must still show text.
    render(<ReachabilityPill reachability={'degraded' as never} />);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });
});
