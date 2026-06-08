import { useRealtimeStatus } from '@/lib/realtime/realtime-context';

// The reconnect strip (UX-DR20, AC3). While the live stream is down AFTER a drop,
// an amber strip states plainly that status is paused; the surfaces below dim
// their last-known state (handled per-pane). Reconnect-survival is a promise, not
// best-effort — server state lives in Postgres and the list refetches on
// reconnect, so nothing is lost. `role="status"` + `aria-live="polite"` announce
// the change once without flooding the screen reader. Shown ONLY for
// `reconnecting`: the first-ever `connecting` has nothing to "re-"connect and
// must not degrade the initial paint.
export function ReconnectStrip(): React.JSX.Element | null {
  const status = useRealtimeStatus();
  if (status !== 'reconnecting') return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-awaiting/15 text-awaiting border-awaiting/30 border-b px-6 py-2 text-sm font-medium"
    >
      Reconnecting… live status paused.
    </div>
  );
}
