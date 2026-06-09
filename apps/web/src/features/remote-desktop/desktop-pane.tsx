import { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { cn } from '@/lib/utils';
import {
  DesktopSocket,
  type DesktopSocketLike,
  type DesktopStatus,
} from './desktop-socket.js';

// The inset remote-desktop pane (FR-8, AR-12, AC1/AC4/AC5; Story 2.6). A noVNC
// RFB canvas bound to a DesktopSocket for the session, rendered BESIDE the
// terminal. Visual: inset — hairline border, NO card shadow, rounded-md frame —
// a window INTO the machine (UX-DR7), matching the terminal pane exactly.
// Read-mostly by default (`viewOnly`, UX-DR7). Accessibility (UX-DR22): a
// preserved visible focus ring on the borderless pane and `Esc` to exit focus.

/** The minimal RFB surface the pane drives (real noVNC RFB or a test fake). */
export interface RfbHandle {
  viewOnly: boolean;
  focus(): void;
  disconnect(): void;
}

/** Build a real noVNC RFB bound to an already-managed WebSocket (read-mostly). */
function defaultRfbFactory(
  el: HTMLElement,
  socket: DesktopSocketLike,
  viewOnly: boolean,
): RfbHandle {
  // RFB accepts a WebSocket instance (the DesktopSocket owns its lifecycle); RFB
  // drives the RFB handshake over it and paints the framebuffer into `el`.
  const rfb = new RFB(el, socket as unknown as WebSocket);
  rfb.viewOnly = viewOnly;
  rfb.scaleViewport = true; // fit the framebuffer to the inset pane
  return rfb as unknown as RfbHandle;
}

export function DesktopPane({
  sessionId,
  viewOnly = true,
  createSocket,
  createRfb,
}: {
  sessionId: string;
  /** Read-mostly by default (UX-DR7); set false only for a deliberate interactive pane. */
  viewOnly?: boolean;
  /** Injectable for tests — never opens a real socket under jsdom. */
  createSocket?: (url: string) => DesktopSocketLike;
  /** Injectable for tests — avoids instantiating real noVNC RFB under jsdom. */
  createRfb?: (el: HTMLElement, socket: DesktopSocketLike, viewOnly: boolean) => RfbHandle;
}): React.JSX.Element {
  // Under Vitest with no injected RFB factory, build no RFB (jsdom has no canvas);
  // folds to the real noVNC factory in the production bundle.
  const vitest = Boolean((import.meta.env as { VITEST?: boolean }).VITEST);
  const rfbFactory = createRfb ?? (vitest ? null : defaultRfbFactory);
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<DesktopStatus>('connecting');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    let rfb: RfbHandle | null = null;
    const socket = new DesktopSocket(
      { sessionId, createSocket },
      {
        onStatus: setStatus,
        onSocket: (ws) => {
          // A reconnect hands a fresh socket → dispose the prior RFB and build a
          // new one, so noVNC re-handshakes and paints a full framebuffer (AC5).
          rfb?.disconnect();
          rfb = rfbFactory ? rfbFactory(el, ws, viewOnly) : null;
        },
      },
    );
    socket.open();

    return () => {
      socket.close();
      rfb?.disconnect();
    };
  }, [sessionId, viewOnly, createSocket, createRfb, rfbFactory]);

  return (
    <div className="flex flex-col gap-2">
      {/* The remote desktop is an interactive application widget: the noVNC canvas
          holds focus and receives keydown. jsx-a11y doesn't model `role=application`
          as interactive, so the focus/keydown rules are disabled here by design. */}
      {/* eslint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={containerRef}
        role="application"
        aria-label="Session remote desktop"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Escape') containerRef.current?.blur();
        }}
        className={cn(
          // Inset: hairline border, rounded-md frame, NO shadow — a window into
          // the machine, not a floating card (matches the terminal pane).
          'h-[60vh] min-h-64 overflow-hidden rounded-md border border-border bg-card p-2',
          // Visible focus ring explicitly preserved on the borderless pane (UX-DR22).
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          // Dim while reconnecting or after a fatal failure.
          (status === 'reconnecting' || status === 'failed') && 'opacity-60',
        )}
      />
      {/* eslint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <div aria-live="polite" className="sr-only">
        {status === 'connected' ? 'remote desktop connected' : ''}
      </div>
      {status === 'connecting' ? (
        <p className="text-muted-foreground text-xs" role="status">
          Connecting to remote desktop…
        </p>
      ) : null}
      {status === 'reconnecting' ? (
        <p className="text-awaiting text-xs" role="status">
          Reconnecting…
        </p>
      ) : null}
      {status === 'failed' ? (
        <p className="text-destructive text-xs" role="alert">
          Remote desktop unavailable — could not attach.
        </p>
      ) : null}
    </div>
  );
}
