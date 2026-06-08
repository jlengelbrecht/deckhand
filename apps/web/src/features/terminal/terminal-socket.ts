import { type TerminalServerControl, terminalServerControlSchema } from '@deckhand/contracts';

// The browser end of the web-terminal stream (FR-7, AC1/AC2; Story 2.4). A
// per-pane imperative WS client (NOT the realtime React context — that carries
// enveloped status events; this carries a raw PTY byte stream). PTY output rides
// as BINARY frames (→ xterm); operator input is sent as BINARY frames; resize
// rides as a typed TEXT control frame. It owns reconnection with the same
// exponential-backoff ramp as the realtime client, and re-opening the same
// `?sessionId=` URL re-attaches to the still-live PTY (the server replays the
// buffer and sends `{ attached, reattached: true }`).

export type TerminalStatus = 'connecting' | 'connected' | 'reconnecting' | 'failed';

/**
 * Close codes the server uses for terminal failures that retrying cannot fix —
 * auth (4401), scope/binding (4403), no-such-session (4404), already-attached or
 * stream-unavailable (4409). On these the client stops reconnecting and reports
 * `failed`; transient closes (incl. the 4408 pair timeout) keep the backoff ramp.
 */
const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([4401, 4403, 4404, 4409]);

/** The minimal socket surface the client drives (real WebSocket or a test fake). */
export interface TerminalSocketLike {
  binaryType: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: (() => void) | null;
}

export interface TerminalSocketHandlers {
  /** A chunk of PTY output (binary) to write to the terminal. */
  onData?: (data: Uint8Array) => void;
  /** A typed server control frame (`attached` drives the reattach announce; `exit`). */
  onControl?: (control: TerminalServerControl) => void;
  /** Connection status transitions (connecting → connected on `attached`; reconnecting on close). */
  onStatus?: (status: TerminalStatus) => void;
}

export interface TerminalSocketOptions {
  sessionId: string;
  /** Lazily resolved so tests can avoid touching `window.location`. */
  url?: (sessionId: string) => string;
  /** Injectable for tests — never opens a real socket under jsdom. */
  createSocket?: (url: string) => TerminalSocketLike;
}

const START_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;

/** Same-origin terminal WS URL (the operator session cookie rides the handshake). */
export function terminalWsUrl(sessionId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/api/v1/terminal?sessionId=${encodeURIComponent(
    sessionId,
  )}`;
}

function toBytes(data: unknown): Uint8Array {
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  // An ArrayBuffer (binaryType='arraybuffer'); cross-realm-safe construction.
  return new Uint8Array(data as ArrayBuffer);
}

export class TerminalSocket {
  private socket: TerminalSocketLike | null = null;
  private status: TerminalStatus = 'connecting';
  private backoff = START_BACKOFF_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly inert: boolean;
  private readonly encoder = new TextEncoder();
  private readonly resolveUrl: (sessionId: string) => string;
  private readonly factory: (url: string) => TerminalSocketLike;

  constructor(
    private readonly opts: TerminalSocketOptions,
    private readonly handlers: TerminalSocketHandlers,
  ) {
    // Under Vitest with NO injected factory, stay inert (jsdom's real WebSocket
    // would attempt a live connection + reconnect loop). Folds to false in prod.
    this.inert = !opts.createSocket && Boolean((import.meta.env as { VITEST?: boolean }).VITEST);
    this.resolveUrl = opts.url ?? terminalWsUrl;
    this.factory =
      opts.createSocket ?? ((u: string) => new WebSocket(u) as unknown as TerminalSocketLike);
  }

  /** Open the stream. No-op when inert (tests that don't inject a socket). */
  open(): void {
    if (this.inert || this.closed) return;
    this.connect();
  }

  private setStatus(status: TerminalStatus): void {
    this.status = status;
    this.handlers.onStatus?.(status);
  }

  private connect(): void {
    const socket = this.factory(this.resolveUrl(this.opts.sessionId));
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.setStatus(this.status === 'connecting' ? 'connecting' : 'reconnecting');

    socket.onmessage = (event): void => {
      // Binary = PTY output; text (string) = a typed control frame.
      if (typeof event.data !== 'string') {
        this.handlers.onData?.(toBytes(event.data));
        return;
      }
      try {
        const control = terminalServerControlSchema.parse(JSON.parse(event.data));
        if (control.type === 'attached') {
          this.backoff = START_BACKOFF_MS; // a clean attach resets the ramp
          this.setStatus('connected');
        }
        this.handlers.onControl?.(control);
      } catch {
        // ignore malformed/unknown control frames
      }
    };

    socket.onclose = (event): void => {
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
    };
    // An errored socket also fires close; let onclose own the reconnect.
    socket.onerror = (): void => undefined;
  }

  /** Send operator input to the PTY as a binary frame. */
  send(data: string): void {
    const bytes = this.encoder.encode(data);
    try {
      this.socket?.send(bytes);
    } catch {
      // a dead socket is handled by onclose → reconnect
    }
  }

  /** Send a resize control frame (text) to the PTY. */
  resize(cols: number, rows: number): void {
    try {
      this.socket?.send(JSON.stringify({ type: 'resize', cols, rows }));
    } catch {
      // ignored — reconnect will re-fit
    }
  }

  getStatus(): TerminalStatus {
    return this.status;
  }

  /** Permanently close the stream (component unmount). */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.socket = null;
  }
}
