// Remote-desktop (noVNC) stream broker (FR-8, AR-12; Story 2.6). The executor
// side of the agent-brokered desktop relay — the exact analogue of `pty.ts`, but
// the bytes are a raw RFB (VNC) stream rather than PTY output. When the Control
// Plane calls the `openDesktopStream` MCP tool, the Agent mints a `streamId`,
// DIALS A SECOND OUTBOUND raw WebSocket back to the Control Plane's
// desktop-ingest endpoint (the VM still opens no inbound port — AC2), and on open
// connects a plain TCP socket to its LOCAL VNC server (`127.0.0.1:5900` by
// default). It then pumps opaque RFB bytes both ways — PURE BINARY PASSTHROUGH,
// no control frames (RFB is self-framing; unlike the terminal there is no
// resize/attached/exit signalling). The byte stream deliberately never touches
// the MCP channel (which validates every frame as JSON-RPC).
//
// There is no PTY, no scrollback ring, and no session/spawner dependency: the
// desktop is a host-level surface. The Control Plane's browser gateway has
// already resolved + owned the session and confirmed the host is
// remote-desktop-capable before signalling this tool, so the broker only has to
// proxy the VNC server. A failed TCP connect closes the dial-back (fail-closed —
// the browser sees "remote desktop unavailable").
import { randomUUID } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import WebSocket from 'ws';

/** The minimal outbound-socket surface the broker needs (subset of `ws.WebSocket`). */
export interface DesktopSocket {
  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: unknown, isBinary: boolean) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  send(data: Buffer): void;
  close(): void;
}

/** The minimal TCP-socket surface the broker needs (subset of `net.Socket`). */
export interface DesktopVncSocket {
  on(event: 'connect', cb: () => void): void;
  on(event: 'data', cb: (data: Buffer) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  write(data: Buffer): void;
  destroy(): void;
}

export interface DesktopTransportDeps {
  /** The Control Plane desktop-ingest endpoint the Agent dials back (ws/wss). */
  desktopWsUrl: string;
  /** The `dk_…` bearer (scope `agents:connect`) — reused from the MCP edge. */
  token: string;
  /** `host:port` of the LOCAL VNC server the Agent proxies (default 127.0.0.1:5900). */
  vncTarget: string;
  /** Injectable WS factory (defaults to `ws`) so tests never open a real socket. */
  createSocket?: (url: string, opts: { headers: Record<string, string> }) => DesktopSocket;
  /** Injectable TCP factory (defaults to `net.connect`) so tests never open a real socket. */
  createVncSocket?: (target: string) => DesktopVncSocket;
  /** Injectable id seam (defaults to `randomUUID`) for deterministic tests. */
  randomId?: () => string;
  /**
   * Max wait for the VNC server's first byte (its RFB ProtocolVersion) after the
   * dial-back opens, before failing closed. Guards a target that accepts TCP but
   * never speaks RFB (a hung/wrong service) — the WS heartbeat keeps both peers
   * alive, so without this the browser would sit on "connecting" forever. */
  vncHandshakeTimeoutMs?: number;
}

/** Default ceiling for the VNC server's first RFB byte after the dial-back opens. */
export const DEFAULT_VNC_HANDSHAKE_TIMEOUT_MS = 10_000;

function defaultCreateSocket(
  url: string,
  opts: { headers: Record<string, string> },
): DesktopSocket {
  return new WebSocket(url, { headers: opts.headers }) as unknown as DesktopSocket;
}

/** Split a `host:port` target (last colon wins, so IPv4 + hostnames are safe). */
function parseTarget(target: string): { host: string; port: number } {
  const idx = target.lastIndexOf(':');
  if (idx <= 0) return { host: target, port: 5900 };
  return { host: target.slice(0, idx), port: Number(target.slice(idx + 1)) };
}

function defaultCreateVncSocket(target: string): DesktopVncSocket {
  const { host, port } = parseTarget(target);
  return netConnect({ host, port }) as unknown as DesktopVncSocket;
}

/** Coerce any `ws` RawData shape (Buffer | Buffer[] | ArrayBuffer) into a Buffer. */
function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data as Uint8Array);
}

/**
 * Open a remote-desktop (noVNC) stream (LIVE in Story 2.6). Mints an opaque
 * `streamId`, dials the outbound desktop socket, and — once that dial-back is
 * open — connects to the local VNC server and pumps bytes both ways. Returns
 * synchronously with `{ streamId }`; the Control Plane pairs the browser to this
 * stream by `streamId`. `sessionId` is accepted for parity/observability; the
 * VNC target is host-level, so the broker does not touch the session/spawner.
 */
export function openDesktopStream(
  sessionId: string,
  deps: DesktopTransportDeps,
): { streamId: string } {
  const streamId = `rdesk_${(deps.randomId ?? randomUUID)()}`;
  const wsFactory = deps.createSocket ?? defaultCreateSocket;
  const vncFactory = deps.createVncSocket ?? defaultCreateVncSocket;
  const url = `${deps.desktopWsUrl}?streamId=${encodeURIComponent(streamId)}`;
  const socket = wsFactory(url, { headers: { Authorization: `Bearer ${deps.token}` } });

  let vnc: DesktopVncSocket | undefined;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = undefined;
    }
    try {
      vnc?.destroy();
    } catch {
      // best-effort
    }
    try {
      socket.close();
    } catch {
      // best-effort
    }
  };

  socket.on('open', () => {
    if (closed) return;
    // Connect to the local VNC server only now that we have a dial-back to send
    // its bytes to. The RFB server speaks first (ProtocolVersion); those early
    // bytes ride the dial-back and the CP relay buffers them until the browser
    // pairs, so the handshake is never lost to the pairing race.
    try {
      vnc = vncFactory(deps.vncTarget);
    } catch {
      // A malformed `vncTarget` (e.g. a non-numeric port → ERR_SOCKET_BAD_PORT)
      // makes `net.connect` throw synchronously — fail closed instead of letting
      // it escape the 'open' handler as an unhandled exception that downs the Agent.
      teardown();
      return;
    }
    // Fail closed if the target accepts TCP but never sends its RFB greeting: a
    // half-open/hung server would otherwise keep the browser on "connecting"
    // indefinitely (both WS peers stay alive, so the relay heartbeat never reaps).
    const handshakeMs = deps.vncHandshakeTimeoutMs ?? DEFAULT_VNC_HANDSHAKE_TIMEOUT_MS;
    handshakeTimer = setTimeout(() => {
      handshakeTimer = undefined;
      teardown();
    }, handshakeMs);
    (handshakeTimer as { unref?: () => void }).unref?.();
    vnc.on('data', (chunk) => {
      // First RFB byte proves the server is live — cancel the handshake guard.
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = undefined;
      }
      try {
        socket.send(chunk);
      } catch {
        teardown();
      }
    });
    // A VNC close (server gone) or error (e.g. ECONNREFUSED — no server) closes
    // the dial-back: fail-closed, the browser surfaces "remote desktop unavailable".
    vnc.on('close', () => teardown());
    vnc.on('error', () => teardown());
  });

  socket.on('message', (data) => {
    // RFB client → server bytes (handshake + pointer/key events). RFB has no text
    // frames, so everything is forwarded to the VNC server verbatim as binary.
    if (!vnc) return;
    try {
      vnc.write(toBuffer(data));
    } catch {
      teardown();
    }
  });

  socket.on('close', () => teardown());
  socket.on('error', () => teardown());

  return { streamId };
}
