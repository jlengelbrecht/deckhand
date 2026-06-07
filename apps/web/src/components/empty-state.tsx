import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface EmptyStateAction {
  label: string;
  onClick?: () => void;
  icon?: LucideIcon;
}

// The one empty-state pattern (UX-DR13): a calm, silent surface — one Deckhand
// sentence in `display-sm` and a SINGLE primary action. No illustration, no
// secondary buttons, no persuasion (calm-instrument voice, UX-DR23).
export function EmptyState({
  title,
  action,
  icon: Icon,
  className,
}: {
  title: string;
  action?: EmptyStateAction;
  icon?: LucideIcon;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-4 py-16 text-center',
        className,
      )}
    >
      {Icon ? <Icon className="text-muted-foreground size-8" aria-hidden="true" /> : null}
      <p className="text-display-sm text-foreground">{title}</p>
      {action ? (
        <Button onClick={action.onClick}>
          {action.icon ? <action.icon aria-hidden="true" /> : null}
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
