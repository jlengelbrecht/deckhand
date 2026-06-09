import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Surface } from '@/components/layout/surface';
import { DesktopPane } from '@/features/remote-desktop/desktop-pane';
import { getHost } from '@/features/registry/registry-api';
import { getSession } from '@/features/sessions/sessions-api';
import { TerminalPane } from '@/features/terminal/terminal-pane';

// The web terminal + remote-desktop surface (FR-7/FR-8, Story 2.4/2.6).
// `/sessions/$sessionId` renders an inset xterm pane bound to the session's PTY,
// and — only when the session's host advertises remote desktop (AC3) — an inset
// noVNC pane BESIDE it (UX-DR7: a pane, not a separate tool). Reading the id from
// the route param makes both surfaces reattach-after-reload. The realtime client
// + shell are mounted by the authed layout; this surface owns the two streams.
export function SessionTerminalRoute(): React.JSX.Element {
  const { sessionId } = useParams({ strict: false }) as { sessionId: string };

  const session = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => getSession(sessionId),
    staleTime: 30_000,
  });
  const hostId = session.data?.hostId;
  const host = useQuery({
    queryKey: ['host', hostId],
    queryFn: () => getHost(hostId as string),
    enabled: Boolean(hostId),
    staleTime: 30_000,
  });

  // AC3: offer the desktop pane only when the host advertises a VNC-renderable
  // desktop. `null` ⇒ simply absent (terminal-only fallback — not broken). `rdp`
  // is config-only in v1 (noVNC is a VNC client; no RDP gateway ships) — render an
  // inset "not yet supported" placeholder rather than a broken VNC pane.
  const desktopType = host.data?.remoteDesktopType ?? null;

  return (
    <Surface title="Terminal">
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          <TerminalPane sessionId={sessionId} />
        </div>
        {desktopType === 'vnc' ? (
          <div className="min-w-0 flex-1">
            <DesktopPane sessionId={sessionId} />
          </div>
        ) : desktopType === 'rdp' ? (
          <div className="min-w-0 flex-1">
            <div
              role="note"
              aria-label="Remote desktop not supported"
              // Inset frame matching the desktop pane — a window into the machine,
              // not a floating card (no shadow); just not wired in v1.
              className="flex h-[60vh] min-h-64 items-center justify-center rounded-md border border-border bg-card p-2 text-muted-foreground text-sm"
            >
              RDP remote desktop is not yet supported.
            </div>
          </div>
        ) : null}
      </div>
    </Surface>
  );
}
