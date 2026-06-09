import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import type { HostSummary, SessionSummary } from '@deckhand/contracts';
import { createQueryClient } from '@/lib/query';
import { SessionTerminalRoute } from './session-terminal';
import * as sessionsApi from '@/features/sessions/sessions-api';
import * as registryApi from '@/features/registry/registry-api';

// Read the route param without a real router, and stub the heavy panes so the
// test stays focused on the AC3 capability gating (no xterm / noVNC).
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ sessionId: 'ses_1' }) }));
vi.mock('@/features/terminal/terminal-pane', () => ({
  TerminalPane: () => <div data-testid="terminal-pane" />,
}));
vi.mock('@/features/remote-desktop/desktop-pane', () => ({
  DesktopPane: () => <div data-testid="desktop-pane" />,
}));
vi.mock('@/features/sessions/sessions-api');
vi.mock('@/features/registry/registry-api');

afterEach(cleanup);

const session = { id: 'ses_1', hostId: 'host_1', status: 'running' } as unknown as SessionSummary;
const host = (remoteDesktopType: 'vnc' | 'rdp' | null): HostSummary =>
  ({
    id: 'host_1',
    name: 'dev-vm',
    address: '10.0.0.5',
    reachability: 'reachable',
    agentId: 'agt_1',
    lastSeenAt: null,
    remoteDesktopType,
    createdAt: '2026-06-07T12:00:00Z',
    updatedAt: '2026-06-07T12:00:00Z',
  }) as HostSummary;

function renderRoute(): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SessionTerminalRoute />
    </QueryClientProvider>,
  );
}

describe('SessionTerminalRoute (Story 2.6, AC3)', () => {
  beforeEach(() => {
    vi.mocked(sessionsApi.getSession).mockResolvedValue(session);
  });

  it('shows the desktop pane beside the terminal when the host advertises remote desktop', async () => {
    vi.mocked(registryApi.getHost).mockResolvedValue(host('vnc'));
    renderRoute();
    expect(screen.getByTestId('terminal-pane')).toBeInTheDocument();
    expect(await screen.findByTestId('desktop-pane')).toBeInTheDocument();
  });

  it('omits the desktop pane when the host has no remote desktop (terminal-only fallback)', async () => {
    vi.mocked(registryApi.getHost).mockResolvedValue(host(null));
    renderRoute();
    expect(screen.getByTestId('terminal-pane')).toBeInTheDocument();
    // Let the session + host queries settle, then confirm the pane stays absent.
    await waitFor(() => expect(registryApi.getHost).toHaveBeenCalled());
    expect(screen.queryByTestId('desktop-pane')).not.toBeInTheDocument();
  });

  it('renders a "not supported" placeholder (not a VNC pane) when the host is rdp (v1 config-only)', async () => {
    vi.mocked(registryApi.getHost).mockResolvedValue(host('rdp'));
    renderRoute();
    expect(screen.getByTestId('terminal-pane')).toBeInTheDocument();
    expect(await screen.findByLabelText('Remote desktop not supported')).toBeInTheDocument();
    // The live noVNC pane must NOT be wired for an rdp host.
    expect(screen.queryByTestId('desktop-pane')).not.toBeInTheDocument();
  });
});
