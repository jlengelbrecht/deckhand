import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/layout/surface';

// FR-14 multi-session pane lands in Epic 2/3; shell renders its empty state.
export function SessionsRoute(): React.JSX.Element {
  return (
    <Surface title="Sessions">
      <EmptyState title="No active sessions." />
    </Surface>
  );
}
