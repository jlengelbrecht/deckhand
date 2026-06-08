import { useParams } from '@tanstack/react-router';
import { Surface } from '@/components/layout/surface';
import { TerminalPane } from '@/features/terminal/terminal-pane';

// The web terminal surface (FR-7, Story 2.4). `/sessions/$sessionId` renders an
// inset xterm pane bound to the session's PTY. Reading the id from the route
// param makes the terminal reattach-after-reload (a reload re-opens the same
// stream URL → the Agent replays the live buffer). The realtime client + shell
// are mounted by the authed layout; this surface owns only the terminal stream.
export function SessionTerminalRoute(): React.JSX.Element {
  const { sessionId } = useParams({ strict: false }) as { sessionId: string };
  return (
    <Surface title="Terminal">
      <TerminalPane sessionId={sessionId} />
    </Surface>
  );
}
