import type { HostReachability } from '@deckhand/contracts';
import { cn } from '@/lib/utils';

// Reachability status pill (UX-DR3/UX-DR22). State is NEVER conveyed by colour
// alone — every pill carries a text label. The Per-Host Agent + live status land
// in a later epic; a freshly registered host reads "Unknown".
const LABELS: Record<HostReachability, string> = {
  unknown: 'Unknown',
  reachable: 'Reachable',
  unreachable: 'Unreachable',
};

const TONES: Record<HostReachability, string> = {
  unknown: 'bg-muted text-muted-foreground',
  reachable: 'bg-success/15 text-success',
  unreachable: 'bg-awaiting/15 text-awaiting',
};

export function ReachabilityPill({
  reachability,
}: {
  reachability: HostReachability;
}): React.JSX.Element {
  // openapi-fetch does no runtime response validation, so a value outside the
  // declared enum (e.g. a future Epic-2 reachability state on an older web build)
  // must still render a text label — state is never conveyed by colour alone
  // (UX-DR22). Fall back to the neutral "Unknown" tone + label.
  const label = LABELS[reachability] ?? 'Unknown';
  const tone = TONES[reachability] ?? TONES.unknown;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
        tone,
      )}
    >
      {label}
    </span>
  );
}
