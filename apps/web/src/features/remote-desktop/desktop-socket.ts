// The browser end of the remote-desktop stream (FR-8, AR-12; Story 2.6). Unlike
// the terminal, the RFB protocol is driven by noVNC's RFB client — so this
// controller does NOT pump bytes; it owns the WebSocket LIFECYCLE (open,
// fatal-vs-transient close, exponential-backoff reconnect, status) and hands each
// freshly-opened socket to the pane via `onSocket`, which builds a new RFB on it.
// A reconnect therefore performs a fresh RFB handshake — noVNC re-negotiates and
// the server pushes a full framebuffer, so there is no stale canvas (AC5). The
// operator session cookie rides the same-origin handshake.

export type DesktopStatus = 'connecting' | 'connected' | 'reconnecting' | 'failed';

/**
 * Close codes the server uses for desktop failures that retrying cannot fix —
 * auth (4401), scope/binding (4403), no-such-session/host (4404), already-attached
 * / stream-unavailable / no-remote-desktop (4409). On these the client stops
 * reconnecting and reports `failed`; transient closes keep the backoff ramp.
 */
const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([4401, 4403, 4404, 4409]);

/** The minimal socket surface the controller drives (real WebSocket or a test fake). */
export interface DesktopSocketLike {
  binaryType: string;
  close(): void;
  addEventListener(type: 'open' | 'close' | 'error', cb: (event: { code?: number }) => void): void;
}

export interface DesktopSocketHandlers {
  /** A freshly-opened socket to bind a new RFB client to (fresh handshake on reconnect). */
  onSocket?: (socket: DesktopSocketLike) => void;
  /** Connection status transitions (connecting → connected on open; reconnecting/failed on close). */
  onStatus?: (status: DesktopStatus) => void;
}

export interface DesktopSocketOptions {
  sessionId: string;
  /** Lazily resolved so tests can avoid touching `window.location`. */
  url?: (sessionId: string) => string;
  /** Injectable for tests — never opens a real socket under jsdom. */
  createSocket?: (url: string) => DesktopSocketLike;
}

const START_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;

/** Same-origin remote-desktop WS URL (the operator session cookie rides the handshake). */
export function remoteDesktopWsUrl(sessionId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/api/v1/remote-desktop?sessionId=${encodeURIComponent(
    sessionId,
  )}`;
}

export class DesktopSocket {
  private socket: DesktopSocketLike | null = null;
  private status: DesktopStatus = 'connecting';
  private backoff = START_BACKOFF_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly inert: boolean;
  private readonly resolveUrl: (sessionId: string) => string;
  private readonly factory: (url: string) => DesktopSocketLike;

  constructor(
    private readonly opts: DesktopSocketOptions,
    private readonly handlers: DesktopSocketHandlers,
  ) {
    // Under Vitest with NO injected factory, stay inert (jsdom's real WebSocket
    // would attempt a live connection + reconnect loop). Folds to false in prod.
    this.inert = !opts.createSocket && Boolean((import.meta.env as { VITEST?: boolean }).VITEST);
    this.resolveUrl = opts.url ?? remoteDesktopWsUrl;
    this.factory =
      opts.createSocket ?? ((u: string) => new WebSocket(u) as unknown as DesktopSocketLike);
  }

  /** Open the stream. No-op when inert (tests that don't inject a socket). */
  open(): void {
    if (this.inert || this.closed) return;
    this.connect();
  }

  private setStatus(status: DesktopStatus): void {
    this.status = status;
    this.handlers.onStatus?.(status);
  }

  private connect(): void {
    const socket = this.factory(this.resolveUrl(this.opts.sessionId));
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.setStatus(this.status === 'connecting' ? 'connecting' : 'reconnecting');

    socket.addEventListener('open', () => {
      if (this.closed) return;
      this.backoff = START_BACKOFF_MS; // a clean open resets the ramp
      this.setStatus('connected');
    });

    socket.addEventListener('close', (event) => {
      if (this.closed) return;
      // A fatal close won't be fixed by retrying — stop the loop (each retry would
      // re-open the URL, mint a fresh stream, and leak a pending relay entry).
      if (event?.code !== undefined && FATAL_CLOSE_CODES.has(event.code)) {
        this.closed = true;
        this.socket = null;
        this.setStatus('failed');
        return;
      }
      this.setStatus('reconnecting');
      const delay = this.backoff;
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
      this.timer = setTimeout(() => this.connect(), delay);
    });
    // An errored socket also fires close; let the close handler own the reconnect.
    socket.addEventListener('error', () => undefined);

    // Hand the fresh socket to the pane so it can bind a new RFB client (a
    // reconnect rebuilds RFB → fresh handshake → full framebuffer, AC5).
    this.handlers.onSocket?.(socket);
  }

  getStatus(): DesktopStatus {
    return this.status;
  }

  /** Permanently close the stream (component unmount). */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      this.socket?.close();
    } catch {
      // best-effort
    }
    this.socket = null;
  }
}
