import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { WS_CONTROL_ACK, WS_CONTROL_ERROR, type WsEventName } from '@deckhand/contracts';

// The first browser consumer of the secure WS surface (`/api/v1/ws`, Story 2.3).
// Story 1.5 built and authenticated the gateway; Story 2.1/2.2 emit
// `host.reachability.changed` / `session.status.changed` on it — but nothing on
// the web ever subscribed. This provider opens ONE socket for the authenticated
// app, decodes the versioned `{ type, version, ts, data }` envelope, and fans
// domain events out to subscribers. It owns reconnection (the SDK gives none for
// a raw socket): exponential backoff, and `connected` only after the server's
// `connection.ack` (UX-DR20).

export type RealtimeStatus = 'connecting' | 'connected' | 'reconnecting';
type EventHandler = (data: unknown) => void;

/** The minimal socket surface the provider drives (real WebSocket or a test fake). */
export interface SocketLike {
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

interface RealtimeValue {
  status: RealtimeStatus;
  subscribe: (type: WsEventName, handler: EventHandler) => () => void;
}

// Default value = "connected, no-op": a component rendered OUTSIDE a provider
// (e.g. an isolated tile unit test) reads as live and never crashes. The real
// provider overrides this.
const RealtimeContext = createContext<RealtimeValue>({
  status: 'connected',
  subscribe: () => () => undefined,
});

const START_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;

/** The same-origin secure WS URL (cookie rides the handshake; wss under TLS). */
export function defaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/api/v1/ws`;
}

export function RealtimeProvider({
  children,
  url = defaultWsUrl,
  createSocket,
}: {
  children: ReactNode;
  /** Lazily resolved so SSR/tests can avoid touching `window.location`. */
  url?: () => string;
  /** Injectable for tests — never opens a real socket under jsdom. */
  createSocket?: (url: string) => SocketLike;
}): React.JSX.Element {
  // Under Vitest with NO injected factory, stay inert (jsdom ships a real
  // WebSocket that would attempt a live connection + reconnect loop). Tests that
  // exercise the stream inject `createSocket` and are unaffected. This folds to
  // `false` in the production bundle.
  const inert = !createSocket && Boolean((import.meta.env as { VITEST?: boolean }).VITEST);
  const [status, setStatus] = useState<RealtimeStatus>(inert ? 'connected' : 'connecting');
  const subscribers = useRef(new Map<string, Set<EventHandler>>());
  const backoff = useRef(START_BACKOFF_MS);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = useRef(false);

  // The currently-open socket, held so unmount can close it (a `const` inside
  // `connect` would leak the live socket past teardown — an authenticated socket
  // outliving logout).
  const active = useRef<SocketLike | null>(null);

  useEffect(() => {
    if (inert) return;
    closed.current = false;

    const factory = createSocket ?? ((u: string) => new WebSocket(u) as unknown as SocketLike);

    const connect = (): void => {
      const socket = factory(url());
      active.current = socket;

      socket.onmessage = (event): void => {
        let frame: { type?: unknown; data?: unknown };
        try {
          frame = JSON.parse(String(event.data)) as { type?: unknown; data?: unknown };
        } catch {
          return; // ignore non-JSON / malformed frames
        }
        if (frame.type === WS_CONTROL_ACK) {
          backoff.current = START_BACKOFF_MS; // a clean handshake resets the ramp
          setStatus('connected');
          return;
        }
        if (frame.type === WS_CONTROL_ERROR) return; // auth failure → server closes next
        const handlers = subscribers.current.get(String(frame.type));
        if (handlers)
          for (const handler of handlers) {
            // One throwing subscriber must not abort delivery to the rest of this
            // frame's handlers.
            try {
              handler(frame.data);
            } catch {
              // a subscriber's failure is its own concern; keep fanning out
            }
          }
      };

      socket.onclose = (): void => {
        if (closed.current) return;
        setStatus('reconnecting');
        const delay = backoff.current;
        backoff.current = Math.min(backoff.current * 2, MAX_BACKOFF_MS);
        timer.current = setTimeout(connect, delay);
      };
      // An errored socket also fires `close`; let onclose own the reconnect.
      socket.onerror = (): void => undefined;
    };

    connect();

    return (): void => {
      closed.current = true;
      if (timer.current) clearTimeout(timer.current);
      // Close the live socket so an authenticated connection never outlives the
      // provider (logout / route teardown). `closed.current` already muted its
      // `onclose` reconnect above.
      active.current?.close();
      active.current = null;
    };
    // The socket factory + url are stable for the provider's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const subscribe = useCallback((type: WsEventName, handler: EventHandler): (() => void) => {
    let set = subscribers.current.get(type);
    if (!set) {
      set = new Set();
      subscribers.current.set(type, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }, []);

  const value = useMemo<RealtimeValue>(() => ({ status, subscribe }), [status, subscribe]);
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

/** The live-connection status (drives the reconnect strip + dimming, AC3). */
export function useRealtimeStatus(): RealtimeStatus {
  return useContext(RealtimeContext).status;
}

/** True while the live stream is connected — tiles dim their live regions when false. */
export function useIsLive(): boolean {
  return useContext(RealtimeContext).status === 'connected';
}

/** Subscribe to a domain event for the component's lifetime (AC2). */
export function useRealtimeEvent(type: WsEventName, handler: EventHandler): void {
  const { subscribe } = useContext(RealtimeContext);
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => subscribe(type, (data) => ref.current(data)), [subscribe, type]);
}
