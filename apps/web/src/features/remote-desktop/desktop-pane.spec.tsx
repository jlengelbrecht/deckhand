import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DesktopPane, type RfbHandle } from './desktop-pane.js';
import type { DesktopSocketLike } from './desktop-socket.js';

afterEach(cleanup);

/** A controllable fake socket whose open/close events the test drives. */
function fakeSocket() {
  const handlers: Record<string, Array<(e: { code?: number }) => void>> = {};
  const socket = {
    binaryType: 'blob',
    close: vi.fn(),
    addEventListener: (type: string, cb: (e: { code?: number }) => void) => {
      (handlers[type] ??= []).push(cb);
    },
  };
  return {
    socket: socket as unknown as DesktopSocketLike,
    close: socket.close,
    open: () => handlers.open?.forEach((cb) => cb({})),
    closeEvent: (code?: number) =>
      handlers.close?.forEach((cb) => cb(code === undefined ? {} : { code })),
  };
}

function setup(props: { viewOnly?: boolean } = {}) {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const rfbs: Array<{ handle: RfbHandle; el: HTMLElement; viewOnly: boolean }> = [];
  const createSocket = (): DesktopSocketLike => {
    const s = fakeSocket();
    sockets.push(s);
    return s.socket;
  };
  const createRfb = (el: HTMLElement, _socket: DesktopSocketLike, viewOnly: boolean): RfbHandle => {
    const handle: RfbHandle = { viewOnly, focus: vi.fn(), disconnect: vi.fn() };
    rfbs.push({ handle, el, viewOnly });
    return handle;
  };
  const utils = render(
    <DesktopPane sessionId="ses_1" createSocket={createSocket} createRfb={createRfb} {...props} />,
  );
  return { sockets, rfbs, ...utils };
}

describe('DesktopPane (Story 2.6)', () => {
  it('renders an inset pane (hairline border, rounded-md, no shadow) with a focus ring', () => {
    setup();
    const pane = screen.getByRole('application', { name: 'Session remote desktop' });
    expect(pane.className).toContain('rounded-md');
    expect(pane.className).toContain('border-border');
    expect(pane.className).not.toContain('shadow');
    expect(pane.className).toContain('focus-visible:ring-2');
    expect(pane).toHaveAttribute('tabindex', '0');
  });

  it('binds a read-mostly (viewOnly) RFB to the opened socket (UX-DR7)', () => {
    const { rfbs } = setup();
    expect(rfbs).toHaveLength(1);
    expect(rfbs[0]!.viewOnly).toBe(true);
  });

  it('honors an explicitly interactive (viewOnly=false) pane', () => {
    const { rfbs } = setup({ viewOnly: false });
    expect(rfbs[0]!.viewOnly).toBe(false);
  });

  it('shows a connecting line until the socket opens, then clears it', () => {
    const { sockets } = setup();
    expect(screen.getByText(/connecting to remote desktop/i)).toBeInTheDocument();
    act(() => sockets[0]!.open());
    expect(screen.queryByText(/connecting to remote desktop/i)).not.toBeInTheDocument();
  });

  it('shows a remote-desktop-unavailable line on a fatal close (4404)', () => {
    const { sockets } = setup();
    act(() => sockets[0]!.closeEvent(4404));
    expect(screen.getByText(/remote desktop unavailable/i)).toBeInTheDocument();
  });

  it('reconnect builds a FRESH RFB (full framebuffer, no stale canvas — AC5)', () => {
    vi.useFakeTimers();
    try {
      const { sockets, rfbs } = setup();
      expect(rfbs).toHaveLength(1);

      // A transient (non-fatal) close schedules a backoff reconnect.
      act(() => sockets[0]!.closeEvent(1006));
      act(() => vi.advanceTimersByTime(500));

      // A second socket opened → a second RFB built; the first was disposed.
      expect(sockets).toHaveLength(2);
      expect(rfbs).toHaveLength(2);
      expect(rfbs[0]!.handle.disconnect).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disposes the RFB + closes the socket on unmount', () => {
    const { sockets, rfbs, unmount } = setup();
    unmount();
    expect(rfbs[0]!.handle.disconnect).toHaveBeenCalled();
    expect(sockets[0]!.close).toHaveBeenCalled();
  });

  it('Esc blurs the desktop pane', async () => {
    const user = userEvent.setup();
    setup();
    const pane = screen.getByRole('application', { name: 'Session remote desktop' });
    pane.focus();
    expect(pane).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(pane).not.toHaveFocus();
  });
});
