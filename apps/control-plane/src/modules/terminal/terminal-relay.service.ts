import { Injectable, Logger, Optional } from '@nestjs/common';
import type { RawData, WebSocket } from 'ws';

/** Pairing-wait ceiling: a side that never finds its partner is closed. */
export const PAIR_TIMEOUT_MS = 15_000;
/** Liveness probe interval for a paired stream — a half-open peer is reaped. */
export const HEARTBEAT_MS = 30_000;
const WS_READY_OPEN = 1; // ws.WebSocket.OPEN
/** Application close codes (4xxx range). */
export const WS_CLOSE_FORBIDDEN = 4403;
export const WS_CLOSE_PAIR_TIMEOUT = 4408;
export const WS_CLOSE_CONFLICT = 4409;
export const WS_CLOSE_IDLE = 4410;

/** A frame buffered before pairing, replayed in arrival order once paired. */
export interface BufferedFrame {
  data: RawData;
  isBinary: boolean;
}

interface PendingStream {
  browser?: WebSocket;
  agent?: WebSocket;
  /** Operator that owns the session (set when the browser side registers). */
  expectedOperatorId?: string;
  /** Operator resolved from the Agent dial-back token (set when the agent registers). */
  agentOperatorId?: string;
  paired: boolean;
  /** Frames each side sent before pairing — flushed to the partner on pair. */
  browserBuffer: BufferedFrame[];
  agentBuffer: BufferedFrame[];
  timer?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  /** Per-side liveness flag for the heartbeat (reset to true on every pong). */
  browserAlive: boolean;
  agentAlive: boolean;
}

/** The minimal liveness surface the heartbeat needs on a real `ws` socket. */
interface Pingable {
  ping?: () => void;
}

/**
 * The web-terminal relay (FR-7; Story 2.4). The agent-brokered terminal stream
 * is two raw WebSockets that meet here by `streamId`: the operator's browser
 * socket (accepted by {@link BrowserTerminalGateway}) and the Agent's dial-back
 * socket (accepted by {@link AgentTerminalGateway}). When BOTH are present the
 * relay pumps frames verbatim between them — binary stays binary (PTY bytes),
 * text stays text (resize/attached/exit control). It is a DUMB PIPE: it never
 * parses PTY data, spawns a process, or runs a command (AC5 trust edge — the
 * relay only forwards opaque frames between two already-authenticated peers).
 *
 * Sides may arrive in EITHER order (the Agent's dial-back can race ahead of the
 * browser's registration), so the first side waits in `pending` until its
 * partner arrives or {@link PAIR_TIMEOUT_MS} elapses. Crucially, each side's
 * `message`/`close` listeners are wired at REGISTER time, not pair time:
 * pre-pairing frames (notably the Agent's scrollback replay, which is sent the
 * instant its dial-back opens — AC2) are BUFFERED in arrival order and flushed
 * to the partner on pair, so a reattach never loses its live buffer to the race.
 *
 * Strict pairing binding (least-privilege): the dial-back is bound to the
 * operator that owns the session. The browser side records the expected operator
 * and the agent side records the operator resolved from its dial-back token; a
 * mismatch is rejected at pair time with {@link WS_CLOSE_FORBIDDEN}. (Per-host
 * binding would need host-scoped agent tokens — today a token authorizes an
 * operator over all hosts it owns; operator binding is the strongest verifiable
 * check available.)
 */
@Injectable()
export class TerminalRelayService {
  private readonly logger = new Logger(TerminalRelayService.name);
  private readonly streams = new Map<string, PendingStream>();

  constructor(
    @Optional() private readonly pairTimeoutMs: number = PAIR_TIMEOUT_MS,
    @Optional() private readonly heartbeatMs: number = HEARTBEAT_MS,
  ) {}

  /**
   * Register the operator's browser socket for a stream. One browser per stream
   * (the per-session single-attach guard lives in the gateway). `operatorId` is
   * the session owner — the agent dial-back must resolve to the same operator.
   */
  registerBrowser(
    streamId: string,
    socket: WebSocket,
    operatorId: string,
    earlyFrames: BufferedFrame[] = [],
  ): void {
    const entry = this.ensure(streamId);
    if (entry.browser) {
      // A second browser for the same stream — reject the newcomer, keep the live one.
      this.closeSocket(socket, WS_CLOSE_CONFLICT, 'terminal already attached');
      return;
    }
    entry.browser = socket;
    entry.expectedOperatorId = operatorId;
    this.wire(streamId, entry, 'browser', socket);
    // Frames captured during the gateway's async auth (before this listener was
    // wired) are replayed first, in arrival order.
    for (const f of earlyFrames) this.ingest(streamId, entry, 'browser', f.data, f.isBinary);
    this.tryPair(streamId, entry);
  }

  /**
   * Register the Agent's dial-back socket for a stream. `operatorId` is resolved
   * from the dial-back token; it is checked against the browser's expected owner
   * at pair time (strict binding).
   */
  registerAgent(
    streamId: string,
    socket: WebSocket,
    operatorId: string,
    earlyFrames: BufferedFrame[] = [],
  ): void {
    const entry = this.ensure(streamId);
    if (entry.agent) {
      this.closeSocket(socket, WS_CLOSE_CONFLICT, 'stream already has an agent');
      return;
    }
    entry.agent = socket;
    entry.agentOperatorId = operatorId;
    this.wire(streamId, entry, 'agent', socket);
    // The Agent replays its scrollback the instant its dial-back opens — those
    // frames arrive during the gateway's async auth, BEFORE this listener was
    // wired, so the gateway captures them and we replay them here in order. This
    // is what makes the first attach + every reattach actually show the buffer.
    for (const f of earlyFrames) this.ingest(streamId, entry, 'agent', f.data, f.isBinary);
    this.tryPair(streamId, entry);
  }

  /** Whether a stream id is currently tracked (pending or paired). */
  has(streamId: string): boolean {
    return this.streams.has(streamId);
  }

  /** Tracked stream count (observability/tests). */
  get size(): number {
    return this.streams.size;
  }

  private ensure(streamId: string): PendingStream {
    const existing = this.streams.get(streamId);
    if (existing) return existing;
    const entry: PendingStream = {
      paired: false,
      browserBuffer: [],
      agentBuffer: [],
      browserAlive: true,
      agentAlive: true,
    };
    entry.timer = setTimeout(() => {
      const e = this.streams.get(streamId);
      if (e && !e.paired) {
        this.logger.warn(`terminal stream ${streamId} timed out waiting to pair`);
        this.close(streamId, WS_CLOSE_PAIR_TIMEOUT, 'terminal pairing timed out');
      }
    }, this.pairTimeoutMs);
    // Don't keep the process alive on a dangling pending stream.
    (entry.timer as { unref?: () => void }).unref?.();
    this.streams.set(streamId, entry);
    return entry;
  }

  /**
   * Wire a side's `message`/`close`/`error` listeners at REGISTER time. Before
   * pairing, frames are buffered (so the partner-not-yet-present race never drops
   * data); a close before pairing tears the pending stream down. After pairing,
   * frames forward live and a close tears both sides down.
   */
  private wire(
    streamId: string,
    entry: PendingStream,
    side: 'browser' | 'agent',
    socket: WebSocket,
  ): void {
    socket.on('message', (data: RawData, isBinary: boolean) => {
      const e = this.streams.get(streamId);
      if (!e) return;
      this.ingest(streamId, e, side, data, isBinary);
    });
    const teardown = (): void => this.close(streamId);
    socket.on('close', teardown);
    socket.on('error', teardown);
    socket.on('pong', () => {
      const e = this.streams.get(streamId);
      if (!e) return;
      if (side === 'browser') e.browserAlive = true;
      else e.agentAlive = true;
    });
  }

  private tryPair(streamId: string, entry: PendingStream): void {
    if (!entry.browser || !entry.agent || entry.paired) return;

    // Strict binding: the dial-back must belong to the session owner.
    if (
      entry.expectedOperatorId !== undefined &&
      entry.agentOperatorId !== undefined &&
      entry.expectedOperatorId !== entry.agentOperatorId
    ) {
      this.logger.warn(
        `terminal stream ${streamId} operator mismatch — rejecting dial-back (expected ${entry.expectedOperatorId}, got ${entry.agentOperatorId})`,
      );
      this.close(streamId, WS_CLOSE_FORBIDDEN, 'stream operator mismatch');
      return;
    }

    entry.paired = true;
    if (entry.timer) clearTimeout(entry.timer);

    // Flush each side's pre-pairing frames to its partner, in arrival order,
    // BEFORE live frames flow — this is the scrollback replay the agent sent on
    // dial-back open (AC2). Then live forwarding (wired in `wire`) takes over.
    for (const frame of entry.agentBuffer) this.forward(streamId, entry.browser, frame.data, frame.isBinary);
    for (const frame of entry.browserBuffer) this.forward(streamId, entry.agent, frame.data, frame.isBinary);
    entry.agentBuffer = [];
    entry.browserBuffer = [];

    this.startHeartbeat(streamId, entry);
    this.logger.log(`terminal stream ${streamId} paired`);
  }

  /** Buffer (pre-pair) or forward (post-pair) one frame from a side to its partner. */
  private ingest(
    streamId: string,
    entry: PendingStream,
    side: 'browser' | 'agent',
    data: RawData,
    isBinary: boolean,
  ): void {
    if (!entry.paired) {
      (side === 'browser' ? entry.browserBuffer : entry.agentBuffer).push({ data, isBinary });
      return;
    }
    this.forward(streamId, side === 'browser' ? entry.agent : entry.browser, data, isBinary);
  }

  /** Forward one frame to a peer, preserving binary/text framing. */
  private forward(streamId: string, to: WebSocket | undefined, data: RawData, isBinary: boolean): void {
    if (!to || to.readyState !== WS_READY_OPEN) return;
    try {
      to.send(data, { binary: isBinary });
    } catch {
      this.close(streamId);
    }
  }

  /**
   * Reap a half-open paired stream (NFR-5). A peer whose TCP died silently never
   * fires `close`; the heartbeat pings each side every interval and closes the
   * stream (freeing the agent PTY sink) if a side misses the prior ping's pong.
   */
  private startHeartbeat(streamId: string, entry: PendingStream): void {
    entry.browserAlive = true;
    entry.agentAlive = true;
    entry.heartbeat = setInterval(() => {
      const e = this.streams.get(streamId);
      if (!e || !e.paired) return;
      if (!e.browserAlive || !e.agentAlive) {
        this.logger.warn(`terminal stream ${streamId} missed a heartbeat — reaping`);
        this.close(streamId, WS_CLOSE_IDLE, 'terminal idle');
        return;
      }
      e.browserAlive = false;
      e.agentAlive = false;
      for (const socket of [e.browser, e.agent]) {
        try {
          (socket as unknown as Pingable | undefined)?.ping?.();
        } catch {
          this.close(streamId);
          return;
        }
      }
    }, this.heartbeatMs);
    (entry.heartbeat as { unref?: () => void }).unref?.();
  }

  private closeSocket(socket: WebSocket, code?: number, reason?: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // ignore — best-effort teardown
    }
  }

  /** Close + forget a stream, tearing down whichever sockets are present. */
  private close(streamId: string, code?: number, reason?: string): void {
    const entry = this.streams.get(streamId);
    if (!entry) return;
    this.streams.delete(streamId);
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    for (const socket of [entry.browser, entry.agent]) {
      if (!socket) continue;
      this.closeSocket(socket, code, reason);
    }
  }
}
