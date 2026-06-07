import { Link } from '@tanstack/react-router';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { NAV_ITEMS } from './nav-items';

// The primary nav rail (md+). Full label + icon on `lg`; icon-only with a
// tooltip on `md`. The accessible name is always present (aria-label) so the
// icon-only state stays usable with a screen reader (AC4). The mobile `sm`
// experience is the Sheet in <MobileNav/>.
export function NavRail(): React.JSX.Element {
  return (
    <nav aria-label="Primary" className="flex flex-col gap-1 p-2">
      {NAV_ITEMS.map((item) => (
        <Tooltip key={item.to}>
          <TooltipTrigger asChild>
            <Link
              to={item.to}
              aria-label={item.label}
              activeProps={{ 'aria-current': 'page', 'data-active': 'true' }}
              className={cn(
                'group flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors',
                'hover:bg-accent hover:text-accent-foreground',
                'focus-visible:ring-ring focus-visible:ring-[3px]',
                'data-[active=true]:bg-accent data-[active=true]:text-foreground',
              )}
            >
              <item.icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">{item.label}</span>
            </Link>
          </TooltipTrigger>
          {/* Tooltip only matters when the label is hidden (md). */}
          <TooltipContent side="right" className="lg:hidden">
            {item.label}
          </TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
