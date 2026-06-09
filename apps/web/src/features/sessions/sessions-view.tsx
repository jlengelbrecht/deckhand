import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { SessionStatus, SessionSummary } from '@deckhand/contracts';
import { EmptyState } from '@/components/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useIsLive, useRealtimeEvent, useRealtimeStatus } from '@/lib/realtime/realtime-context';
import { ATTACHABLE, SessionTile } from './session-tile';
import { SESSIONS_QUERY_KEY, useSessions } from './use-sessions';

// Terminal states (the Agent is no longer tracking the session): once a session
// is terminated/exited/failed it drops off the live pane so the operator's view
// stays the set of CURRENT sessions. Its end-of-life is recorded in the audit log;
// a Done/history view is a later concern.
const TERMINAL_STATUSES = new Set<SessionStatus>(['terminated', 'exited', 'failed']);

// Awaiting-first, then newest-first (UX-DR5: a stuck session is unmissable).
function sortAwaitingFirst(sessions: SessionSummary[]): SessionSummary[] {
  const rank = (s: SessionSummary): number => (s.status === 'blocked' ? 0 : 1);
  return [...sessions].sort(
    (a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt),
  );
}

/**
 * Multi-session pane (FR-6, UX-DR5/DR20). Lists session tiles, reflects live
 * `session.status.changed` events by invalidating the list (no polling, AC2),
 * refetches on WS reconnect to restore current status (AC3), and dims the
 * last-known state while the stream is down.
 */
export function SessionsView(): React.JSX.Element {
  const { sessions: allSessions, loading } = useSessions();
  // Live pane shows only current sessions; a terminate/exit drops the tile (AC4 —
  // "get rid of it"), driven by the same `session.status.changed` invalidation.
  const sessions = allSessions.filter((s) => !TERMINAL_STATUSES.has(s.status));
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isLive = useIsLive();
  // Dim last-known state only AFTER a drop (`reconnecting`), never on the
  // first-ever `connecting` — the initial paint must not arrive pre-dimmed (AC3).
  const reconnecting = useRealtimeStatus() === 'reconnecting';

  // AC2: a status event drives the UI — invalidate so the authoritative list
  // refetches (the UI reflects events, it does not poll for primary state).
  useRealtimeEvent('session.status.changed', () => {
    void qc.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
  });

  // AC3: on (re)connect, refetch so current status is restored after a drop.
  useEffect(() => {
    if (isLive) void qc.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
  }, [isLive, qc]);

  if (loading) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  if (sessions.length === 0) {
    return <EmptyState title="No sessions running." />;
  }

  return (
    // Last-known state dims while the live stream is down after a drop (AC3).
    <div
      className={cn('grid gap-3 transition-opacity sm:grid-cols-2', reconnecting && 'opacity-60')}
      aria-label="Sessions"
    >
      {/* Keyboard-first attach (UX-DR6): `a` on the focused tile opens its
          terminal. This is a focusable shortcut region — full roving-tabindex /
          listbox semantics arrive with the command palette (a later story); the
          tile's own controls (Attach/Terminate/Resolve) stay individually
          reachable and are the primary accessible affordances. */}
      {/* eslint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
      {sortAwaitingFirst(sessions).map((session) => (
        <div
          key={session.id}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'a' && ATTACHABLE.has(session.status)) {
              e.preventDefault();
              void navigate({ to: '/sessions/$sessionId', params: { sessionId: session.id } });
            }
          }}
          className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SessionTile session={session} />
        </div>
      ))}
      {/* eslint-enable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
    </div>
  );
}
