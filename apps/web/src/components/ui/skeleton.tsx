import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// shadcn/ui Skeleton — the loading placeholder used by future data surfaces
// (TanStack Query isPending → skeletons, per the architecture's loading rule).
function Skeleton({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="skeleton"
      className={cn('bg-accent animate-pulse rounded-md', className)}
      {...props}
    />
  );
}

export { Skeleton };
