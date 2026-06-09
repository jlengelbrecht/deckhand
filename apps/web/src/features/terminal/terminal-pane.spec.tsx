import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TerminalPane, type TerminalHandle } from './terminal-pane.js';
import type { TerminalSocketLike } from './terminal-socket.js';

// The inline hook-gate prompt has its own spec + data providers; stub it here so
// the terminal-pane tests stay focused on the stream (no QueryClient/network).
vi.mock('@/features/co-pilot/approval-prompt', () => ({ SessionApprovalGate: () => null }));

afterEach(cleanup);

/** A controllable fake socket + a way to drive its message/close callbacks. */
function fakeSocket() {
  const sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  const socket = {
    binaryType: 'blob',
    send: (d: string | ArrayBufferLike | ArrayBufferView) => void sent.push(d),
    close: vi.fn(),
    onopen: null as (() => void) | null,
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onclose: null as ((e?: { code?: number }) => void) | null,
    onerror: null as (() => void) | null,
  };
  return {
    socket: socket as unknown as TerminalSocketLike,
    sent,
    message: (data: unknown) => socket.onmessage?.({ data }),
    close: (code?: number) => socket.onclose?.(code === undefined ? undefined : { code }),
  };
}

/** A fake xterm handle whose write/focus/onInput are observable. */
function fakeTerminal() {
  const writes: Uint8Array[] = [];
  let inputCb: ((d: string) => void) | undefined;
  const setForeground = vi.fn();
  const handle: TerminalHandle = {
    write: (data) => void writes.push(data),
    onInput: (cb) => {
      inputCb = cb;
    },
    focus: vi.fn(),
    fit: () => ({ cols: 80, rows: 24 }),
    setForeground,
    dispose: vi.fn(),
  };
  return { handle, writes, setForeground, type: (d: string) => inputCb?.(d) };
}

function setup() {
  const sock = fakeSocket();
  const term = fakeTerminal();
  const utils = render(
    <TerminalPane
      sessionId="ses_1"
      createSocket={() => sock.socket}
      createTerminal={() => term.handle}
    />,
  );
  return { sock, term, ...utils };
}

describe('TerminalPane (Story 2.4)', () => {
  it('renders an inset pane (hairline border, rounded-md, no shadow) with a focus ring', () => {
    setup();
    const pane = screen.getByRole('application', { name: 'Session terminal' });
    expect(pane.className).toContain('rounded-md');
    expect(pane.className).toContain('border-border');
    expect(pane.className).not.toContain('shadow');
    expect(pane.className).toContain('focus-visible:ring-2');
    expect(pane).toHaveAttribute('tabindex', '0');
  });

  it('writes incoming PTY bytes to the terminal', () => {
    const { sock, term } = setup();
    sock.message(new TextEncoder().encode('hello').buffer);
    expect(term.writes).toHaveLength(1);
    expect(new TextDecoder().decode(term.writes[0]!)).toBe('hello');
  });

  it('sends typed input to the socket as a binary frame', () => {
    const { sock, term } = setup();
    term.type('ls\r');
    // The effect also sends an initial resize (text); the input is the binary frame.
    const input = sock.sent.find((f) => ArrayBuffer.isView(f)) as Uint8Array | undefined;
    expect(input).toBeDefined();
    expect(new TextDecoder().decode(input!)).toBe('ls\r');
  });

  it('announces "reattached, live" only on a reattach (not first attach)', () => {
    const { sock } = setup();
    const live = document.querySelector('[aria-live="polite"]')!;

    act(() => sock.message(JSON.stringify({ type: 'attached', reattached: false })));
    expect(live.textContent).toBe('');

    act(() => sock.message(JSON.stringify({ type: 'attached', reattached: true })));
    expect(live.textContent).toBe('reattached, live');
  });

  it('shows a "Session ended." line on an exit control frame', () => {
    const { sock } = setup();
    act(() => sock.message(JSON.stringify({ type: 'exit', exitCode: 0 })));
    expect(screen.getByText('Session ended.')).toBeInTheDocument();
  });

  it('stops sending input after an exit control frame (P7)', () => {
    const { sock, term } = setup();
    act(() => sock.message(JSON.stringify({ type: 'exit', exitCode: 0 })));
    const before = sock.sent.length;
    term.type('should-not-send');
    expect(sock.sent.length).toBe(before);
  });

  it('shows a terminal-unavailable line on a fatal close (P4)', () => {
    const { sock } = setup();
    act(() => sock.close(4404));
    expect(screen.getByText(/terminal unavailable/i)).toBeInTheDocument();
  });

  it('applies the theme foreground to the terminal on mount (UX-DR22 contrast)', () => {
    const { term } = setup();
    // Captured from the live resolved colour, not a one-time pre-theme value.
    expect(term.setForeground).toHaveBeenCalled();
  });

  it('re-applies the foreground when the theme class toggles (no dark-on-dark)', async () => {
    const { term } = setup();
    term.setForeground.mockClear();
    act(() => document.documentElement.classList.add('dark'));
    await waitFor(() => expect(term.setForeground).toHaveBeenCalled());
    document.documentElement.classList.remove('dark');
  });

  it('Esc blurs the terminal pane', async () => {
    const user = userEvent.setup();
    setup();
    const pane = screen.getByRole('application', { name: 'Session terminal' });
    pane.focus();
    expect(pane).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(pane).not.toHaveFocus();
  });
});
