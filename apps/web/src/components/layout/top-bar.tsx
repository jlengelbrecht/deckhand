import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { logout } from '@/features/auth/auth-api';
import { useSession } from '@/features/auth/use-session';
import { MobileNav } from './mobile-nav';
import { ThemeToggle } from './theme-toggle';

// The top bar carries the mobile nav trigger (sm only — the rail owns the brand
// on md+), the operator identity + sign-out (FR-2), and the theme toggle. The
// kill-switch and command palette are later stories.
export function TopBar(): React.JSX.Element {
  const { session } = useSession();
  const navigate = useNavigate();

  async function signOut(): Promise<void> {
    // Logout is idempotent server-side; navigate to /login regardless of a
    // transient failure so the operator is never stranded on the shell.
    try {
      await logout();
    } catch {
      // ignore — the gate will re-evaluate at /login
    }
    await navigate({ to: '/login' });
  }

  return (
    <header className="flex h-14 items-center gap-2 border-b px-4">
      <MobileNav />
      <span className="font-semibold md:hidden">Deckhand</span>
      <div className="ml-auto flex items-center gap-3">
        {session?.operator ? (
          <span className="text-mono hidden text-muted-foreground sm:inline" data-testid="operator-email">
            {session.operator.email}
          </span>
        ) : null}
        <ThemeToggle />
        <Button variant="outline" size="sm" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </header>
  );
}
