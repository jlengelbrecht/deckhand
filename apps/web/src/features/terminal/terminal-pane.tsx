import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { cn } from '@/lib/utils';
import { SessionApprovalGate } from '@/features/co-pilot/approval-prompt';
import {
  TerminalSocket,
  type TerminalSocketLike,
  type TerminalStatus,
} from './terminal-socket.js';

// The inset web-terminal pane (FR-7, AC1/AC2/AC4; Story 2.4). An xterm.js terminal
// bound to a TerminalSocket for the session. Visual: inset — hairline border, NO
// card shadow, rounded-md outer frame — a window INTO the machine (UX-DR6).
// Accessibility (UX-DR22): a preserved visible focus ring on the borderless pane,
// `Esc` exits terminal focus, and an aria-live region announces "reattached, live"
// when the stream reattaches after a reconnect.

/** The minimal terminal surface the pane drives (real xterm or a test fake). */
export interface TerminalHandle {
  write(data: Uint8Array): void;
  onInput(cb: (data: string) => void): void;
  focus(): void;
  fit(): { cols: number; rows: number } | null;
  /** Update the terminal's text colour (kept in sync with the active theme). */
  setForeground(color: string): void;
  dispose(): void;
}

/** An inert terminal — used under Vitest when no real xterm is injected (jsdom
 * has no canvas), so route-level tests can mount the pane without crashing. */
function noopTerminalFactory(): TerminalHandle {
  return {
    write: () => undefined,
    onInput: () => undefined,
    focus: () => undefined,
    fit: () => null,
    setForeground: () => undefined,
    dispose: () => undefined,
  };
}

/** Wrap a real xterm.js Terminal + fit addon as a {@link TerminalHandle}. */
export function defaultTerminalFactory(el: HTMLElement): TerminalHandle {
  const computed = getComputedStyle(el);
  const term = new Terminal({
    fontFamily: computed.fontFamily || 'monospace',
    fontSize: 13,
    cursorBlink: true,
    // Neutral canvas with colored glyphs (UX): the pane's own background shows
    // through; glyphs inherit the surface foreground.
    allowTransparency: true,
    theme: { background: 'rgba(0,0,0,0)', foreground: computed.color || undefined },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  return {
    write: (data) => term.write(data),
    onInput: (cb) => void term.onData(cb),
    focus: () => term.focus(),
    fit: () => {
      try {
        fit.fit();
        return { cols: term.cols, rows: term.rows };
      } catch {
        return null;
      }
    },
    // Keep the canvas transparent (the pane's bg shows through) and only swap the
    // foreground so the glyphs track the active theme.
    setForeground: (color) => {
      term.options.theme = { ...term.options.theme, background: 'rgba(0,0,0,0)', foreground: color };
    },
    dispose: () => term.dispose(),
  };
}

export function TerminalPane({
  sessionId,
  createSocket,
  createTerminal,
}: {
  sessionId: string;
  /** Injectable for tests — never opens a real socket under jsdom. */
  createSocket?: (url: string) => TerminalSocketLike;
  /** Injectable for tests — avoids instantiating real xterm under jsdom. */
  createTerminal?: (el: HTMLElement) => TerminalHandle;
}): React.JSX.Element {
  // Under Vitest with no injected factory, use an inert terminal (jsdom has no
  // canvas); folds to the real xterm factory in the production bundle.
  const vitest = Boolean((import.meta.env as { VITEST?: boolean }).VITEST);
  const terminalFactory =
    createTerminal ?? (vitest ? noopTerminalFactory : defaultTerminalFactory);
  const containerRef = useRef<HTMLDivElement>(null);
  const endedRef = useRef(false);
  const [status, setStatus] = useState<TerminalStatus>('connecting');
  const [ended, setEnded] = useState(false);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    endedRef.current = false;
    const term = terminalFactory(el);

    // Keep the terminal's text colour in sync with the active theme. The design
    // tokens flip on the documentElement `dark` class; capturing the colour once
    // at construction races the theme and can leave dark-on-dark glyphs (UX-DR22).
    // Re-read the resolved colour now, on the next frame (FOUC), and whenever the
    // theme class changes.
    const applyForeground = (): void => {
      const color = getComputedStyle(el).color;
      if (color) term.setForeground(color);
    };
    applyForeground();
    const fgFrame = requestAnimationFrame(applyForeground);
    const themeObserver = new MutationObserver(applyForeground);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    const socket = new TerminalSocket(
      { sessionId, createSocket },
      {
        onData: (bytes) => term.write(bytes),
        onControl: (control) => {
          if (control.type === 'attached' && control.reattached) setAnnounce('reattached, live');
          if (control.type === 'exit') {
            endedRef.current = true;
            setEnded(true);
          }
        },
        onStatus: setStatus,
      },
    );
    // Stop forwarding keystrokes once the PTY has exited (the downstream process
    // is gone; sending would be a no-op write into a dead session).
    term.onInput((data) => {
      if (!endedRef.current) socket.send(data);
    });
    socket.open();

    const pushFit = (): void => {
      const dims = term.fit();
      if (dims) socket.resize(dims.cols, dims.rows);
    };
    pushFit();
    const observer = new ResizeObserver(pushFit);
    observer.observe(el);

    return () => {
      cancelAnimationFrame(fgFrame);
      themeObserver.disconnect();
      observer.disconnect();
      socket.close();
      term.dispose();
    };
  }, [sessionId, createSocket, terminalFactory]);

  return (
    <div className="flex flex-col gap-2">
      {/* A terminal is an interactive application widget: xterm must hold focus
          and receive keydown. jsx-a11y's heuristics don't model `role=application`
          as interactive, so the focus/keydown rules are disabled here by design. */}
      {/* eslint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={containerRef}
        role="application"
        aria-label="Session terminal"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Escape') containerRef.current?.blur();
        }}
        className={cn(
          // Inset: hairline border, rounded-md frame, NO shadow — a window into
          // the machine, not a floating card.
          'h-[60vh] min-h-64 overflow-hidden rounded-md border border-border bg-card p-2 text-mono',
          // Visible focus ring explicitly preserved on the borderless pane (UX-DR22).
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          // Dim last-known buffer while reconnecting or after a fatal failure.
          (status === 'reconnecting' || status === 'failed') && 'opacity-60',
        )}
      />
      {/* eslint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
      {/* Coalesced SR announce — "reattached, live" on reconnect (AC2/UX-DR22). */}
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>
      {/* Inline hook-gate approve/deny prompt (FR-13 / AR-17; Story 2.5, UX-DR6) —
          renders only while a gated tool call is awaiting the operator. */}
      <SessionApprovalGate sessionId={sessionId} />
      {status === 'reconnecting' ? (
        <p className="text-awaiting text-xs" role="status">
          Reconnecting…
        </p>
      ) : null}
      {status === 'failed' ? (
        <p className="text-destructive text-xs" role="alert">
          Terminal unavailable — could not attach.
        </p>
      ) : null}
      {ended ? (
        <p className="text-muted-foreground text-mono text-xs" role="status">
          Session ended.
        </p>
      ) : null}
    </div>
  );
}
