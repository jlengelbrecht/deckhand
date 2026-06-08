import { Surface } from '@/components/layout/surface';
import { SessionsView } from '@/features/sessions/sessions-view';

// Multi-session pane (FR-6, Story 2.3): list / attach-surface / terminate with
// live status. The realtime client + reconnect strip are mounted by the authed
// layout shell; this surface subscribes to `session.status.changed`.
export function SessionsRoute(): React.JSX.Element {
  return (
    <Surface title="Sessions">
      <SessionsView />
    </Surface>
  );
}
