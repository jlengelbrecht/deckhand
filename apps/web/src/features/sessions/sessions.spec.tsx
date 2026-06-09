import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStatus, SessionSummary } from '@deckhand/contracts';
import { RealtimeProvider, type SocketLike } from '@/lib/realtime/realtime-context';
import { renderWithRouter } from '@/test/render-router';
import { SessionStatePill } from './session-state-pill';
import { SessionTile } from './session-tile';
import { SessionsView } from './sessions-view';
import * as api from './sessions-api';

vi.mock('./sessions-api');

const baseSession = (overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 'ses_01JABCDEFGHJKMNPQRSTVWXYZ0',
  hostId: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
  projectId: 'prj_01JABCDEFGHJKMNPQRSTVWXYZ0',
  mode: 'normal',
  status: 'running',
  agentPid: 4242,
  startedAt: '2026-06-08T12:00:00.000Z',
  endedAt: null,
  blockedReason: null,
  createdAt: '2026-06-08T12:00:00.000Z',
  updatedAt: '2026-06-08T12:00:00.000Z',
  ...overrides,
});

afterEach(() => vi.clearAllMocks());

describe('SessionStatePill (UX-DR3)', () => {
  const cases: [SessionStatus, string][] = [
    ['spawning', 'Spawning'],
    ['running', 'Running'],
    ['blocked', 'Awaiting you'],
    ['exited', 'Complete'],
    ['terminated', 'Terminated'],
    ['failed', 'Failed'],
  ];
  it.each(cases)('renders %s as the labelled "%s" pill', (status, label) => {
    render(<SessionStatePill status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe('SessionTile (UX-DR5)', () => {
  it('shows host/project/mode + the state pill', async () => {
    const session = baseSession();
    const { container } = await renderWithRouter(<SessionTile session={session} />);
    expect(screen.getByText(/host_01JABCDEFGHJKMNPQRSTVWXYZ0 ·/)).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    // running → cyan accent edge, never blank.
    expect(container.querySelector('.border-l-running')).not.toBeNull();
  });

  it('renders a blocked session loud: amber edge + inline prompt + jump-to-resolve (AC5)', async () => {
    const session = baseSession({ status: 'blocked', blockedReason: 'Approve `rm -rf build/`?' });
    const { container } = await renderWithRouter(<SessionTile session={session} />);
    expect(screen.getByText('Awaiting you')).toBeInTheDocument();
    expect(screen.getByText('Approve `rm -rf build/`?')).toBeInTheDocument();
    // Resolve jumps to the session's TERMINAL (where the inline prompt lives,
    // UX-DR6), NOT the v2 Decisions queue (Story 2.5 / Critical Signal #3).
    expect(screen.getByRole('link', { name: 'Resolve' })).toHaveAttribute(
      'href',
      '/sessions/ses_01JABCDEFGHJKMNPQRSTVWXYZ0',
    );
    expect(container.querySelector('.border-l-awaiting')).not.toBeNull();
  });

  it('does not offer Terminate on a terminal session', async () => {
    await renderWithRouter(<SessionTile session={baseSession({ status: 'terminated' })} />);
    expect(screen.queryByRole('button', { name: 'Terminate' })).toBeNull();
  });

  it('does not offer Terminate on a still-spawning session (Agent not tracking it yet)', async () => {
    await renderWithRouter(<SessionTile session={baseSession({ status: 'spawning' })} />);
    expect(screen.queryByRole('button', { name: 'Terminate' })).toBeNull();
  });

  it('offers Attach → /sessions/$sessionId on an attachable session (FR-7, Story 2.4)', async () => {
    await renderWithRouter(<SessionTile session={baseSession({ status: 'running' })} />);
    const attach = screen.getByRole('link', { name: 'Attach' });
    expect(attach).toHaveAttribute('href', '/sessions/ses_01JABCDEFGHJKMNPQRSTVWXYZ0');
  });

  it('does not offer Attach on a still-spawning session (no PTY yet)', async () => {
    await renderWithRouter(<SessionTile session={baseSession({ status: 'spawning' })} />);
    expect(screen.queryByRole('link', { name: 'Attach' })).toBeNull();
  });

  it('does not offer Attach on a terminal session', async () => {
    await renderWithRouter(<SessionTile session={baseSession({ status: 'exited' })} />);
    expect(screen.queryByRole('link', { name: 'Attach' })).toBeNull();
  });
});

describe('terminate destructive confirm (AC4)', () => {
  // Radix Dialog locks `pointer-events` on the body while open; disable
  // userEvent's pointer-events check so the in-portal buttons remain clickable.
  it('cancel → does not call terminateSession', async () => {
    vi.mocked(api.terminateSession).mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await renderWithRouter(<SessionTile session={baseSession({ status: 'running' })} />);

    await user.click(screen.getByRole('button', { name: 'Terminate' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(api.terminateSession).not.toHaveBeenCalled();
  });

  it('confirm → calls terminateSession with the session id', async () => {
    vi.mocked(api.terminateSession).mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await renderWithRouter(<SessionTile session={baseSession({ status: 'running' })} />);

    await user.click(screen.getByRole('button', { name: 'Terminate' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Terminate' }));
    // TanStack Query passes a context object as a 2nd arg — assert on the id arg.
    await waitFor(() => expect(api.terminateSession).toHaveBeenCalled());
    expect(vi.mocked(api.terminateSession).mock.calls[0]?.[0]).toBe(baseSession().id);
  });
});

describe('SessionsView (UX-DR5/DR20)', () => {
  beforeEach(() => {
    vi.mocked(api.getSessions).mockResolvedValue([]);
  });

  it('renders the empty state when there are no sessions', async () => {
    await renderWithRouter(<SessionsView />);
    expect(await screen.findByText('No sessions running.')).toBeInTheDocument();
  });

  it('wraps each tile in a focusable target for the `a`-to-attach shortcut (UX-DR6)', async () => {
    vi.mocked(api.getSessions).mockResolvedValue([baseSession({ status: 'running' })]);
    const user = userEvent.setup();
    const { container } = await renderWithRouter(<SessionsView />, { initialPath: '/sessions' });

    await screen.findByText('Running');
    const wrapper = container.querySelector('[tabindex="0"]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.className).toContain('focus-visible:ring-ring');

    // Pressing `a` on the focused tile navigates to its terminal without error
    // (the destination route render is exercised in routes.spec).
    (wrapper as HTMLElement).focus();
    await user.keyboard('a');
    expect(screen.getByRole('link', { name: 'Attach' })).toHaveAttribute(
      'href',
      '/sessions/ses_01JABCDEFGHJKMNPQRSTVWXYZ0',
    );
  });

  it('sorts a blocked session first (unmissable, AC5)', async () => {
    vi.mocked(api.getSessions).mockResolvedValue([
      baseSession({ id: 'ses_running', status: 'running', createdAt: '2026-06-08T13:00:00.000Z' }),
      baseSession({
        id: 'ses_blocked',
        status: 'blocked',
        blockedReason: 'Approve deploy?',
        createdAt: '2026-06-08T11:00:00.000Z',
      }),
    ]);
    await renderWithRouter(<SessionsView />);

    const pills = await screen.findAllByText(/Awaiting you|Running/);
    expect(pills[0]?.textContent).toBe('Awaiting you'); // blocked floats above the newer running tile
  });

  it('drops terminated/exited/failed sessions from the live pane (terminate "gets rid of it")', async () => {
    vi.mocked(api.getSessions).mockResolvedValue([
      baseSession({ id: 'ses_running', status: 'running' }),
      baseSession({ id: 'ses_terminated', status: 'terminated' }),
      baseSession({ id: 'ses_exited', status: 'exited' }),
      baseSession({ id: 'ses_failed', status: 'failed' }),
    ]);
    await renderWithRouter(<SessionsView />);

    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('Terminated')).not.toBeInTheDocument();
    expect(screen.queryByText('Complete')).not.toBeInTheDocument(); // exited pill label
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  it('shows the empty state when every session is terminal', async () => {
    vi.mocked(api.getSessions).mockResolvedValue([
      baseSession({ id: 'ses_t', status: 'terminated' }),
    ]);
    await renderWithRouter(<SessionsView />);
    expect(await screen.findByText('No sessions running.')).toBeInTheDocument();
  });

  it('AC2: a session.status.changed event invalidates the list (refetch, no polling)', async () => {
    vi.mocked(api.getSessions).mockResolvedValue([baseSession({ status: 'running' })]);
    const sockets: FakeSocket[] = [];
    const createSocket = (): SocketLike => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    };
    // SessionsView now uses the router (Attach link + `a`-shortcut navigate), so
    // mount it inside a router; the realtime provider supplies the fake socket.
    await renderWithRouter(
      <RealtimeProvider url={() => 'ws://test'} createSocket={createSocket}>
        <SessionsView />
      </RealtimeProvider>,
      { initialPath: '/sessions' },
    );

    await waitFor(() => expect(api.getSessions).toHaveBeenCalledTimes(1));
    act(() => {
      sockets[0]!.emit({ type: 'connection.ack', version: 1, ts: 't', data: {} });
      sockets[0]!.emit({
        type: 'session.status.changed',
        version: 1,
        ts: 't',
        data: { sessionId: 'ses_x', status: 'terminated' },
      });
    });
    await waitFor(() => expect(vi.mocked(api.getSessions).mock.calls.length).toBeGreaterThan(1));
  });
});

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}
