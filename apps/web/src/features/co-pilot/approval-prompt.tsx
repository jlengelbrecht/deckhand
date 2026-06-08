import { useMemo, useState } from 'react';
import type { SessionApprovalRequested, SessionApprovalResolved } from '@deckhand/contracts';
import { Button } from '@/components/ui/button';
import { useRealtimeEvent } from '@/lib/realtime/realtime-context';
import { usePendingApprovals, useResolveApproval } from './use-approvals';

/** The minimal shape the inline prompt renders (from the query or the WS event). */
export interface ApprovalView {
  approvalId: string;
  toolName: string;
  toolSummary: string;
}

/**
 * The inline hook-gate approve/deny prompt (FR-13 / AR-17; Story 2.5, UX-DR6).
 * Rendered INSIDE the terminal pane when a gated tool call pauses. Presentational
 * — the container ({@link SessionApprovalGate}) owns the data + actions.
 *
 * Voice/tone (UX-DR23): literal machine values verbatim (the tool + command),
 * calm-instrument copy, and NO default-selected / auto-focused "Approve" (a
 * banned pattern). State is the `awaiting` amber ramp, never color-only (icon +
 * label). a11y (UX-DR22): `role="group"` + an `aria-live` announce + keyboard reach.
 */
export function ApprovalPrompt({
  approval,
  onApprove,
  onDeny,
  pending,
  error,
  extraCount = 0,
}: {
  approval: ApprovalView;
  onApprove: (alwaysAllow: boolean) => void;
  onDeny: () => void;
  pending: boolean;
  /** A failed resolve attempt — surfaced inline so a dropped decision is never silent. */
  error?: string | null;
  /** How many OTHER gates are queued behind this one (parallel tool calls). */
  extraCount?: number;
}): React.JSX.Element {
  const [alwaysAllow, setAlwaysAllow] = useState(false);

  return (
    <div
      role="group"
      aria-label="Tool approval required"
      className="flex flex-col gap-2 rounded-md border border-awaiting/40 bg-awaiting/10 p-3 text-sm"
    >
      <div aria-live="polite" className="flex items-center gap-2 font-medium text-awaiting">
        {/* icon + label — never color-only (UX-DR22) */}
        <span aria-hidden="true">⏸</span>
        <span>Approval required</span>
      </div>
      <p className="text-foreground">
        The agent wants to run <span className="font-mono text-xs">{approval.toolName}</span>.
      </p>
      {/* Literal machine value verbatim (UX-DR23). */}
      <pre className="overflow-x-auto rounded bg-secondary px-2 py-1 font-mono text-xs text-foreground">
        {approval.toolSummary}
      </pre>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={alwaysAllow}
          onChange={(e) => setAlwaysAllow(e.target.checked)}
          disabled={pending}
        />
        Always allow this for this project
      </label>
      <div className="flex items-center gap-2">
        {/* No default-selected/auto-focused Approve (UX-DR23 ban): neither button
            is autoFocused; Approve carries the action color, Deny is destructive. */}
        <Button variant="default" onClick={() => onApprove(alwaysAllow)} disabled={pending}>
          Approve
        </Button>
        <Button variant="destructive" onClick={onDeny} disabled={pending}>
          Deny
        </Button>
        {pending ? (
          <span aria-live="polite" className="text-xs text-muted-foreground">
            Submitting…
          </span>
        ) : null}
      </div>
      {/* A failed resolve keeps the prompt up and says so — never a silent drop. */}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t deliver the decision: {error}. The action is still blocked — try again.
        </p>
      ) : null}
      {extraCount > 0 ? (
        <p className="text-xs text-muted-foreground">
          +{extraCount} more {extraCount === 1 ? 'gate' : 'gates'} awaiting after this one.
        </p>
      ) : null}
    </div>
  );
}

function toView(
  a: { id?: string; approvalId?: string; toolName: string; toolSummary: string },
): ApprovalView {
  return { approvalId: a.approvalId ?? a.id ?? '', toolName: a.toolName, toolSummary: a.toolSummary };
}

/** Cap on the resolved-id suppression set so it can't grow unbounded over a very
 *  long-lived session (approvalIds are unique ULIDs, so evicting the oldest is safe
 *  — a resolved id is never re-issued). */
const RESOLVED_IDS_CAP = 256;

function addResolvedId(prev: Set<string>, id: string): Set<string> {
  if (prev.has(id)) return prev;
  const next = new Set(prev).add(id);
  if (next.size <= RESOLVED_IDS_CAP) return next;
  // FIFO-evict the oldest (Set preserves insertion order).
  return new Set([...next].slice(next.size - RESOLVED_IDS_CAP));
}

/**
 * Wires the inline prompt to live state for a session (Story 2.5): hydrates from
 * the pending-approvals query on mount (reload survival, UX-DR20), adds on a
 * `session.approval.requested` event, removes on `session.approval.resolved`, and
 * resolves via the REST mutation. The prompt stays up until the resolve SUCCEEDS
 * (or the authoritative resolved event lands) — a FAILED resolve never silently
 * drops the gate; it surfaces the error and keeps the prompt so the operator can
 * retry (the agent is still blocked). Renders nothing when no gate is pending.
 */
export function SessionApprovalGate({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const { approvals } = usePendingApprovals(sessionId);
  const { resolve, pending } = useResolveApproval(sessionId);
  // WS-delivered approvals (added beyond the initial query) + the ids already
  // resolved (via a successful resolve or the authoritative event). The active
  // prompt is DERIVED from these + the query — no setState-in-effect.
  const [added, setAdded] = useState<Map<string, ApprovalView>>(new Map());
  const [resolvedIds, setResolvedIds] = useState<Set<string>>(new Set());
  // A failed resolve, keyed to its approval so a stale error never bleeds onto the
  // next (different) gate when this one is removed by an external resolved event.
  const [failure, setFailure] = useState<{ approvalId: string; message: string } | null>(null);

  useRealtimeEvent('session.approval.requested', (data) => {
    const req = data as SessionApprovalRequested;
    if (req.sessionId !== sessionId) return;
    setAdded((prev) => new Map(prev).set(req.approvalId, toView(req)));
  });

  useRealtimeEvent('session.approval.resolved', (data) => {
    const res = data as SessionApprovalResolved;
    if (res.sessionId !== sessionId) return;
    setResolvedIds((prev) => addResolvedId(prev, res.approvalId));
  });

  const queue = useMemo(() => {
    const merged = new Map<string, ApprovalView>();
    for (const a of approvals) merged.set(a.id, toView(a));
    for (const [k, v] of added) merged.set(k, v);
    for (const rid of resolvedIds) merged.delete(rid);
    return [...merged.values()];
  }, [approvals, added, resolvedIds]);

  const active = queue[0];
  if (!active) return null;

  const settle = async (decision: 'approve' | 'deny', alwaysAllow: boolean): Promise<void> => {
    setFailure(null);
    try {
      await resolve({ approvalId: active.approvalId, decision, scope: alwaysAllow ? 'always' : 'once' });
      // Confirmed by the server → drop the prompt (the resolved event reconciles too).
      setResolvedIds((prev) => addResolvedId(prev, active.approvalId));
    } catch (err) {
      // The server did NOT record the decision (network / 5xx). Keep the prompt up
      // and say so — the agent stays blocked, so a silent drop would be the worst
      // outcome. A genuine 409 (already resolved) is reconciled by the resolved event.
      setFailure({
        approvalId: active.approvalId,
        message: err instanceof Error ? err.message : 'request failed',
      });
    }
  };

  return (
    <ApprovalPrompt
      // Reset per-approval local state (the always-allow toggle) so a checked
      // toggle never leaks from a resolved gate onto the next, different one.
      key={active.approvalId}
      approval={active}
      pending={pending}
      error={failure?.approvalId === active.approvalId ? failure.message : null}
      extraCount={queue.length - 1}
      onApprove={(always) => void settle('approve', always)}
      onDeny={() => void settle('deny', false)}
    />
  );
}
