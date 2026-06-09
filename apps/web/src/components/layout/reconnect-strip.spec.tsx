import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RealtimeProvider, type SocketLike } from '@/lib/realtime/realtime-context';
import { ReconnectStrip } from './reconnect-strip';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  drop(): void {
    this.onclose?.();
  }
}

const ack = { type: 'connection.ack', version: 1, ts: 't', data: {} };

function setup() {
  const sockets: FakeSocket[] = [];
  const createSocket = (): SocketLike => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  render(
    <RealtimeProvider url={() => 'ws://test'} createSocket={createSocket}>
      <ReconnectStrip />
    </RealtimeProvider>,
  );
  return { sockets };
}

describe('ReconnectStrip (AC3)', () => {
  it('stays hidden on the first-ever connecting (nothing to re-connect)', () => {
    setup();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stays hidden once connected', () => {
    const { sockets } = setup();
    act(() => sockets[0]!.emit(ack));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('appears only after a drop (reconnecting)', () => {
    vi.useFakeTimers();
    try {
      const { sockets } = setup();
      act(() => sockets[0]!.emit(ack));
      act(() => sockets[0]!.drop());
      expect(screen.getByRole('status').textContent).toContain('Reconnecting');
    } finally {
      vi.useRealTimers();
    }
  });
});
