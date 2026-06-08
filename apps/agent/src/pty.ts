// Web-terminal stream broker (FR-7, AR-7; Story 2.4). The architecture's
// `apps/agent/pty.ts`. This is the executor side of the agent-brokered terminal
// relay: when the Control Plane calls the `openTerminalStream` MCP tool, the
// Agent attaches a sink to the session's PTY and DIALS A SECOND OUTBOUND raw
// WebSocket back to the Control Plane's terminal-ingest endpoint carrying the
// minted `streamId` (the VM still opens no inbound port — AC2). PTY output rides
// that socket as BINARY frames; operator input arrives as BINARY frames;
// low-frequency control (resize / attached / exit) rides as typed TEXT frames.
//
// The byte stream deliberately does NOT touch the MCP channel (which validates
// every frame as JSON-RPC) — `openTerminalStream` is only the typed signal.
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  type TerminalServerControl,
  terminalClientControlSchema,
} from '@deckhand/contracts';
import type { SessionSpawner, TerminalSink } from './session-spawner.js';

/** The minimal outbound-socket surface the broker needs (subset of `ws.WebSocket`). */
export interface TerminalSocket {
  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: unknown, isBinary: boolean) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  send(data: string | Buffer): void;
  close(): void;
}

export interface TerminalTransportDeps {
  /** The Control Plane terminal-ingest endpoint the Agent dials back (ws/wss). */
  terminalWsUrl: string;
  /** The `dk_…` bearer (scope `agents:connect`) — reused from the MCP edge. */
  token: string;
  /** Injectable WS factory (defaults to `ws`) so tests never open a real socket. */
  createSocket?: (url: string, opts: { headers: Record<string, string> }) => TerminalSocket;
  /** Injectable id seam (defaults to `randomUUID`) for deterministic tests. */
  randomId?: () => string;
}

function defaultCreateSocket(
  url: string,
  opts: { headers: Record<string, string> },
): TerminalSocket {
  return new WebSocket(url, { headers: opts.headers }) as unknown as TerminalSocket;
}

function sendControl(socket: TerminalSocket, frame: TerminalServerControl): void {
  try {
    socket.send(JSON.stringify(frame));
  } catch {
    // a dead socket is torn down by its own close/error handler
  }
}

/**
 * Open a terminal PTY stream for a running session (LIVE in Story 2.4). Verifies
 * the session exists up-front (a bad id throws so the MCP handler maps it to a
 * typed `isError`), mints an opaque `streamId`, and dials the outbound terminal
 * socket. Returns synchronously with `{ streamId }` — the dial-back proceeds via
 * socket events; the Control Plane pairs the browser to this stream by `streamId`.
 * Closing the dial-back DETACHES the sink (it never kills the PTY — the session
 * outlives any single terminal attach; reattach (AC2) depends on this).
 */
export function openTerminalStream(
  spawner: SessionSpawner,
  sessionId: string,
  deps: TerminalTransportDeps,
): { streamId: string } {
  if (!spawner.has(sessionId)) {
    throw new Error(`session ${sessionId} is not running`);
  }

  const streamId = `term_${(deps.randomId ?? randomUUID)()}`;
  const factory = deps.createSocket ?? defaultCreateSocket;
  const url = `${deps.terminalWsUrl}?streamId=${encodeURIComponent(streamId)}`;
  const socket = factory(url, { headers: { Authorization: `Bearer ${deps.token}` } });

  let detach: (() => void) | undefined;

  socket.on('open', () => {
    const sink: TerminalSink = {
      write: (data) => {
        try {
          socket.send(Buffer.from(data, 'utf8'));
        } catch {
          // torn down by close/error
        }
      },
      close: (exitCode) => {
        // The PTY ended — tell the browser its real exit code, then close the dial-back.
        sendControl(socket, { type: 'exit', exitCode });
        socket.close();
      },
    };

    let reattached = false;
    try {
      const attached = spawner.attach(sessionId, sink);
      reattached = attached.reattached;
      detach = attached.detach;
    } catch {
      // The session vanished between has() and attach() — close the dial-back.
      socket.close();
      return;
    }
    // attach() already replayed the scrollback to the sink (binary); announce the
    // (re)attach so the browser can say "reattached, live" (AC2/UX-DR22).
    sendControl(socket, { type: 'attached', reattached });
  });

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      // PTY input from the operator's keyboard.
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      try {
        spawner.write(sessionId, text);
      } catch {
        // session ended mid-stream — ignore; close will follow
      }
      return;
    }
    // A typed text control frame (resize today).
    try {
      const frame = terminalClientControlSchema.parse(JSON.parse(String(data)));
      if (frame.type === 'resize') spawner.resize(sessionId, frame.cols, frame.rows);
    } catch {
      // ignore malformed/unknown control frames
    }
  });

  socket.on('close', () => detach?.());
  socket.on('error', () => detach?.());

  return { streamId };
}
