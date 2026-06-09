import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { SessionStatus, SessionSummary } from '@deckhand/contracts';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { SessionStatePill } from './session-state-pill';
import { TerminateConfirm } from './terminate-confirm';
import { useTerminateSession } from './use-sessions';

// The 3px left accent edge encodes lifecycle state (UX-DR5) — it NEVER renders
// without its same-tile pill (the edge is the fast read; the pill is the labelled,
// accessible read).
const EDGE: Record<SessionStatus, string> = {
  spawning: 'border-l-running',
  running: 'border-l-running',
  blocked: 'border-l-awaiting',
  exited: 'border-l-success',
  terminated: 'border-l-destructive',
  failed: 'border-l-destructive',
};

// Terminable = a session the Agent is actually tracking. `spawning` is excluded:
// the spawn round-trip may not have landed, so the Agent isn't tracking the id yet
// and a terminate would be a dead-end (the service maps that to a 409). A spawn
// that hangs/fails resolves via the spawn path (→ `failed`), not the operator.
const TERMINABLE = new Set<SessionStatus>(['running', 'blocked']);

// Attachable = a session with a live PTY (FR-7; Story 2.4). `spawning` has no PTY
// yet; terminal states have none. Exported so the Sessions pane's `a` shortcut
// targets the same set.
export const ATTACHABLE = new Set<SessionStatus>(['running', 'blocked']);

/**
 * Session tile (UX-DR5). Header (host / project / mode) in mono, a live state
 * pill, and — for a `blocked` session — the loud amber treatment: amber edge +
 * pill, the blocking reason inline, and a jump-to-resolve link to the session's
 * TERMINAL, where the inline hook-gate prompt lives (Story 2.5 / UX-DR6 — NOT the
 * v2 Decisions queue). Terminate is a destructive confirm (AC4).
 */
export function SessionTile({ session }: { session: SessionSummary }): React.JSX.Element {
  const status = session.status;
  const blocked = status === 'blocked';
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { terminate, pending, error } = useTerminateSession();

  const onConfirm = (): void => {
    void terminate(session.id)
      .then(() => setConfirmOpen(false))
      .catch(() => undefined); // error surfaces inline via the hook
  };

  return (
    <Card
      className={cn(
        'border-l-[3px] transition-shadow hover:shadow-md',
        EDGE[status] ?? 'border-l-border',
      )}
    >
      <CardContent className="flex flex-col gap-3 pt-6">
        <div className="flex items-start justify-between gap-2">
          <span className="text-mono text-muted-foreground text-xs">
            {session.hostId} · {session.projectId} · {session.mode}
          </span>
          <SessionStatePill status={status} />
        </div>

        {blocked && session.blockedReason ? (
          <p className="text-awaiting text-sm font-semibold">{session.blockedReason}</p>
        ) : null}

        <div className="flex items-center gap-2" aria-live="polite">
          {blocked ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/sessions/$sessionId" params={{ sessionId: session.id }}>
                Resolve
              </Link>
            </Button>
          ) : null}
          {ATTACHABLE.has(status) ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/sessions/$sessionId" params={{ sessionId: session.id }}>
                Attach
              </Link>
            </Button>
          ) : null}
          {TERMINABLE.has(status) ? (
            <Button variant="destructive" size="sm" onClick={() => setConfirmOpen(true)}>
              Terminate
            </Button>
          ) : null}
        </div>

        {/* While the confirm dialog is open it owns the error region — avoid a
            second `role="alert"` for one failure. Shown on the tile only once the
            dialog has closed. */}
        {error && !confirmOpen ? (
          <p role="alert" aria-live="polite" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </CardContent>

      <TerminateConfirm
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onConfirm={onConfirm}
        pending={pending}
        error={error}
      />
    </Card>
  );
}
