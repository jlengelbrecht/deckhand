import { MobileNav } from './mobile-nav';
import { ThemeToggle } from './theme-toggle';

// The top bar carries the mobile nav trigger (sm only — the rail owns the brand
// on md+) and the theme toggle. Kill-switch, auth state, and the command
// palette are later stories.
export function TopBar(): React.JSX.Element {
  return (
    <header className="flex h-14 items-center gap-2 border-b px-4">
      <MobileNav />
      <span className="font-semibold md:hidden">Deckhand</span>
      <div className="ml-auto flex items-center gap-2">
        <ThemeToggle />
      </div>
    </header>
  );
}
