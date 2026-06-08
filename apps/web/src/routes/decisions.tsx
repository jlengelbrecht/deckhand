import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/layout/surface';

// The "what needs you" queue (Supervisor escalations) is v2; the shell renders
// its empty state. Calm-instrument voice: literal, no urgency theatre.
export function DecisionsRoute(): React.JSX.Element {
  return (
    <Surface title="Decisions">
      <EmptyState title="Nothing needs you right now." />
    </Surface>
  );
}
