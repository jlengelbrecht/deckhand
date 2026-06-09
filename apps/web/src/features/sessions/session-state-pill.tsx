import type { SessionStatus } from '@deckhand/contracts';
import { cn } from '@/lib/utils';

// Session state pill (UX-DR3/UX-DR22). State is NEVER colour-only — every pill
// carries a text label; the live (spawning/running) states also carry a pulsing
// dot, which degrades to a static dot under `prefers-reduced-motion` (the label
// is always present). The state ramp tokens (running/awaiting/success/
// destructive) are Story 1.3's design system.
const LABELS: Record<SessionStatus, string> = {
  spawning: 'Spawning',
  running: 'Running',
  blocked: 'Awaiting you',
  exited: 'Complete',
  terminated: 'Terminated',
  failed: 'Failed',
};

const TONES: Record<SessionStatus, string> = {
  spawning: 'bg-running/15 text-running',
  running: 'bg-running/15 text-running',
  blocked: 'bg-awaiting/15 text-awaiting',
  exited: 'bg-success/15 text-success',
  terminated: 'bg-destructive/15 text-destructive',
  failed: 'bg-destructive/15 text-destructive',
};

/** The live states pulse (the only motion that conveys meaning, UX). */
const LIVE: Record<SessionStatus, boolean> = {
  spawning: true,
  running: true,
  blocked: false,
  exited: false,
  terminated: false,
  failed: false,
};

export function SessionStatePill({ status }: { status: SessionStatus }): React.JSX.Element {
  // openapi-fetch does no runtime validation, so an out-of-enum status (an older
  // web build seeing a future state) must still render a label — never crash and
  // never colour-only.
  const label = LABELS[status] ?? 'Unknown';
  const tone = TONES[status] ?? 'bg-muted text-muted-foreground';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold',
        tone,
      )}
    >
      {LIVE[status] ? (
        <span
          aria-hidden="true"
          className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none"
        />
      ) : null}
      {label}
    </span>
  );
}
