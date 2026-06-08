import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionApprovalSummary } from '@deckhand/contracts';
import { RealtimeProvider, type SocketLike } from '@/lib/realtime/realtime-context';
import { createQueryClient } from '@/lib/query';
import { renderWithRouter } from '@/test/render-router';
import { ApprovalPrompt, SessionApprovalGate } from './approval-prompt';
import * as api from './co-pilot-api';

vi.mock('./co-pilot-api');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const pendingSummary = (over: Partial<SessionApprovalSummary> = {}): SessionApprovalSummary => ({
  id: 'apr_01JABCDEFGHJKMNPQRSTVWXYZ0',
  sessionId: 'ses_1',
  toolName: 'Bash',
  toolSummary: 'Bash: `npm test`',
  status: 'pending',
  scope: null,
  reason: null,
  requestedAt: '2026-06-08T12:00:00.000Z',
  resolvedAt: null,
  ...over,
});

describe('ApprovalPrompt (Story 2.5, UX-DR6/22/23)', () => {
  const approval = { approvalId: 'apr_1', toolName: 'Bash', toolSummary: 'Bash: `npm test`' };

  it('renders the tool + verbatim summary in the amber awaiting tone, axe-clean (UX-DR22)', async () => {
    const { container } = render(
      <ApprovalPrompt approval={approval} onApprove={vi.fn()} onDeny={vi.fn()} pending={false} />,
    );
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText('Bash: `npm test`')).toBeInTheDocument();
    expect(container.querySelector('.bg-awaiting\\/10, .border-awaiting\\/40')).not.toBeNull();
    // role=group + aria-live announce (UX-DR22).
    expect(screen.getByRole('group', { name: 'Tool approval required' })).toBeInTheDocument();
    // The spec mandates an axe-clean assertion, not just role/label presence.
    expect(await axe(container)).toHaveNoViolations();
  });

  it('disables both actions and shows a pending state while a resolve is in flight', () => {
    render(<ApprovalPrompt approval={approval} onApprove={vi.fn()} onDeny={vi.fn()} pending={true} />);
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(screen.getByText('Submitting…')).toBeInTheDocument();
  });

  it('surfaces a resolve failure inline (never a silent drop) and keeps the actions usable', () => {
    render(
      <ApprovalPrompt
        approval={approval}
        onApprove={vi.fn()}
        onDeny={vi.fn()}
        pending={false}
        error="control plane unreachable"
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/control plane unreachable/);
    expect(alert).toHaveTextContent(/still blocked/);
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('shows a "+N more" indicator when other gates are queued', () => {
    render(
      <ApprovalPrompt approval={approval} onApprove={vi.fn()} onDeny={vi.fn()} pending={false} extraCount={2} />,
    );
    expect(screen.getByText(/\+2 more gates awaiting/)).toBeInTheDocument();
  });

  it('does NOT auto-focus/pre-select Approve (UX-DR23 ban) and offers both actions', () => {
    render(<ApprovalPrompt approval={approval} onApprove={vi.fn()} onDeny={vi.fn()} pending={false} />);
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    // Neither action is the document's active element on mount.
    expect(document.activeElement).not.toBe(approve);
    expect(document.body.contains(approve)).toBe(true);
  });

  it('Approve sends scope once by default and always when the toggle is checked', async () => {
    const onApprove = vi.fn();
    render(<ApprovalPrompt approval={approval} onApprove={onApprove} onDeny={vi.fn()} pending={false} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onApprove).toHaveBeenLastCalledWith(false);

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onApprove).toHaveBeenLastCalledWith(true);
  });

  it('Deny calls onDeny', async () => {
    const onDeny = vi.fn();
    render(<ApprovalPrompt approval={approval} onApprove={vi.fn()} onDeny={onDeny} pending={false} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDeny).toHaveBeenCalledTimes(1);
  });
});

describe('SessionApprovalGate (Story 2.5)', () => {
  it('hydrates a pending approval from the query and resolves it (once)', async () => {
    vi.mocked(api.getPendingApprovals).mockResolvedValue([pendingSummary()]);
    vi.mocked(api.resolveApproval).mockResolvedValue(pendingSummary({ status: 'approved' }));

    await renderWithRouter(<SessionApprovalGate sessionId="ses_1" />);

    expect(await screen.findByText('Bash: `npm test`')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Approve' }));

    // react-query passes a 2nd context arg to the mutationFn — assert the payload.
    expect(vi.mocked(api.resolveApproval).mock.calls[0]![0]).toEqual({
      sessionId: 'ses_1',
      approvalId: 'apr_01JABCDEFGHJKMNPQRSTVWXYZ0',
      decision: 'approve',
      scope: 'once',
    });
    // The prompt clears once the server CONFIRMS the resolve.
    await waitFor(() => expect(screen.queryByText('Bash: `npm test`')).not.toBeInTheDocument());
  });

  it('keeps the prompt up and surfaces an error when the resolve FAILS (no silent drop)', async () => {
    vi.mocked(api.getPendingApprovals).mockResolvedValue([pendingSummary()]);
    vi.mocked(api.resolveApproval).mockRejectedValue(new Error('control plane unreachable'));

    await renderWithRouter(<SessionApprovalGate sessionId="ses_1" />);
    expect(await screen.findByText('Bash: `npm test`')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Approve' }));

    // The decision did not land: the prompt stays + an error alert appears.
    expect(await screen.findByRole('alert')).toHaveTextContent(/control plane unreachable/);
    expect(screen.getByText('Bash: `npm test`')).toBeInTheDocument();
  });

  it('appears on a requested WS event and disappears on resolved (UX-DR20)', async () => {
    vi.mocked(api.getPendingApprovals).mockResolvedValue([]);
    let socket: SocketLike | undefined;
    const createSocket = (): SocketLike => {
      socket = {
        close: vi.fn(),
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      return socket;
    };

    render(
      <QueryClientProvider client={createQueryClient()}>
        <RealtimeProvider createSocket={createSocket}>
          <SessionApprovalGate sessionId="ses_1" />
        </RealtimeProvider>
      </QueryClientProvider>,
    );

    const frame = (type: string, data: unknown) =>
      act(() => socket?.onmessage?.({ data: JSON.stringify({ type, version: 1, ts: '2026-06-08T12:00:00.000Z', data }) }));

    frame('session.approval.requested', {
      approvalId: 'apr_9',
      sessionId: 'ses_1',
      hostId: 'host_1',
      projectId: 'prj_1',
      toolName: 'Edit',
      toolSummary: 'Edit: src/a.ts',
      requestedAt: '2026-06-08T12:00:00.000Z',
    });
    expect(await screen.findByText('Edit: src/a.ts')).toBeInTheDocument();

    frame('session.approval.resolved', {
      approvalId: 'apr_9',
      sessionId: 'ses_1',
      status: 'denied',
      scope: null,
      resolvedAt: '2026-06-08T12:00:01.000Z',
    });
    await waitFor(() => expect(screen.queryByText('Edit: src/a.ts')).not.toBeInTheDocument());
  });
});
