import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RealtimeProvider,
  type SocketLike,
  useRealtimeEvent,
  useRealtimeStatus,
} from './realtime-context';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closedByClient = false;
  close(): void {
    this.closedByClient = true;
  }
  /** Deliver a server frame. */
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  /** Simulate the server dropping the connection. */
  drop(): void {
    this.onclose?.();
  }
}

function Probe(): React.JSX.Element {
  const status = useRealtimeStatus();
  const [last, setLast] = useState('none');
  useRealtimeEvent('session.status.changed', (data) => setLast((data as { sessionId: string }).sessionId));
  return (
    <>
      <span data-testid="status">{status}</span>
      <span data-testid="last">{last}</span>
    </>
  );
}

function setup() {
  const sockets: FakeSocket[] = [];
  const createSocket = (): SocketLike => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  const view = render(
    <RealtimeProvider url={() => 'ws://test/api/v1/ws'} createSocket={createSocket}>
      <Probe />
    </RealtimeProvider>,
  );
  return { sockets, view };
}

const ack = { type: 'connection.ack', version: 1, ts: '2026-06-08T12:00:00.000Z', data: {} };

afterEach(() => vi.useRealTimers());

describe('RealtimeProvider (Story 2.3)', () => {
  it('starts connecting and flips to connected on the server connection.ack', () => {
    const { sockets } = setup();
    expect(screen.getByTestId('status').textContent).toBe('connecting');
    act(() => sockets[0]!.emit(ack));
    expect(screen.getByTestId('status').textContent).toBe('connected');
  });

  it('dispatches a session.status.changed frame to subscribers (AC2)', () => {
    const { sockets } = setup();
    act(() => sockets[0]!.emit(ack));
    act(() =>
      sockets[0]!.emit({
        type: 'session.status.changed',
        version: 1,
        ts: '2026-06-08T12:00:00.000Z',
        data: { sessionId: 'ses_abc', status: 'terminated' },
      }),
    );
    expect(screen.getByTestId('last').textContent).toBe('ses_abc');
  });

  it('ignores malformed / non-JSON frames without crashing', () => {
    const { sockets } = setup();
    act(() => sockets[0]!.onmessage?.({ data: 'not-json' }));
    expect(screen.getByTestId('status').textContent).toBe('connecting');
  });

  it('goes reconnecting on a drop and reconnects after the backoff (AC3)', () => {
    vi.useFakeTimers();
    const { sockets } = setup();
    act(() => sockets[0]!.emit(ack));
    expect(screen.getByTestId('status').textContent).toBe('connected');

    act(() => sockets[0]!.drop());
    expect(screen.getByTestId('status').textContent).toBe('reconnecting');

    act(() => void vi.advanceTimersByTime(500));
    expect(sockets).toHaveLength(2); // a fresh socket was opened

    act(() => sockets[1]!.emit(ack));
    expect(screen.getByTestId('status').textContent).toBe('connected');
  });

  it('closes the live socket on unmount (no leaked authenticated connection)', () => {
    const { sockets, view } = setup();
    act(() => sockets[0]!.emit(ack));
    expect(sockets[0]!.closedByClient).toBe(false);
    act(() => view.unmount());
    expect(sockets[0]!.closedByClient).toBe(true);
  });

  it('keeps fanning out a frame when one subscriber throws', () => {
    const sockets: FakeSocket[] = [];
    const createSocket = (): SocketLike => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    };
    const good = vi.fn();
    function TwoSubs(): React.JSX.Element {
      useRealtimeEvent('session.status.changed', () => {
        throw new Error('boom');
      });
      useRealtimeEvent('session.status.changed', good);
      return <span />;
    }
    render(
      <RealtimeProvider url={() => 'ws://test/api/v1/ws'} createSocket={createSocket}>
        <TwoSubs />
      </RealtimeProvider>,
    );
    act(() => sockets[0]!.emit(ack));
    act(() =>
      sockets[0]!.emit({
        type: 'session.status.changed',
        version: 1,
        ts: '2026-06-08T12:00:00.000Z',
        data: { sessionId: 'ses_xyz', status: 'exited' },
      }),
    );
    expect(good).toHaveBeenCalledTimes(1);
  });
});
