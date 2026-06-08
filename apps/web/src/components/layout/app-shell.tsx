import type { ReactNode } from 'react';
import { ModalStackProvider } from './modal-stack';
import { NavRail } from './nav-rail';
import { ReconnectStrip } from './reconnect-strip';
import { TopBar } from './top-bar';

// The app shell: a sidebar rail (md+) beside a content column with the top bar.
// Responsive (UX-DR19): full rail (w-60, labels) on lg, icon rail (w-16) on md,
// hidden on sm where <MobileNav/> takes over. Wrapped in ModalStackProvider so
// the one-level modal rule is enforceable app-wide.
export function AppShell({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <ModalStackProvider>
      <div className="grid min-h-svh md:grid-cols-[auto_1fr]">
        <aside
          aria-label="Sidebar"
          className="bg-card hidden border-r md:flex md:w-16 md:flex-col lg:w-60"
        >
          <div className="flex h-14 items-center px-4 font-semibold">
            <span className="hidden lg:inline">Deckhand</span>
            <span className="lg:hidden" aria-hidden="true">
              D
            </span>
          </div>
          <NavRail />
        </aside>
        <div className="flex min-w-0 flex-col">
          <TopBar />
          <ReconnectStrip />
          <main className="flex-1 p-6">{children}</main>
        </div>
      </div>
    </ModalStackProvider>
  );
}
