import { Link } from '@tanstack/react-router';
import { MenuIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useModalStack } from './modal-stack';
import { NAV_ITEMS } from './nav-items';

// The `sm` navigation: a hamburger that opens the rail in a Sheet. Esc closes it
// (Radix), and tapping a destination closes it (SheetClose). The open Sheet
// registers a modal layer so a second overlay can't stack on it (UX-DR19).
export function MobileNav(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const { canOpen, push, pop } = useModalStack();

  // Register the modal layer with the open lifecycle, so an unmount (route
  // change, error boundary) auto-pops and can't jam the one-level guard.
  useEffect(() => {
    if (!open) return;
    push();
    return () => pop();
  }, [open, push, pop]);

  // The rail takes over at md+, so close the Sheet when the viewport grows past
  // the breakpoint — otherwise it lingers over the rail (double nav) and keeps
  // the modal slot occupied.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (): void => {
      if (mq.matches) setOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const onOpenChange = (next: boolean): void => {
    if (next && !canOpen) return; // one-level modal guard
    setOpen(next);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Open navigation" className="md:hidden">
          <MenuIcon className="size-5" aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-64">
        <SheetHeader>
          <SheetTitle>Deckhand</SheetTitle>
        </SheetHeader>
        <nav aria-label="Primary" className="flex flex-col gap-1 px-2">
          {NAV_ITEMS.map((item) => (
            <SheetClose asChild key={item.to}>
              <Link
                to={item.to}
                activeProps={{ 'aria-current': 'page', 'data-active': 'true' }}
                className={cn(
                  'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none',
                  'hover:bg-accent hover:text-accent-foreground',
                  'focus-visible:ring-ring focus-visible:ring-[3px]',
                  'data-[active=true]:bg-accent data-[active=true]:text-foreground',
                )}
              >
                <item.icon className="size-4 shrink-0" aria-hidden="true" />
                {item.label}
              </Link>
            </SheetClose>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
