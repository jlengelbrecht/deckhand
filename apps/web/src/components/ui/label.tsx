import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// Minimal label — native <label> (htmlFor) for accessibility; brand type scale.
function Label({ className, ...props }: ComponentProps<'label'>): React.JSX.Element {
  return (
    // Reusable label primitive: consumers pass `htmlFor` to associate it with a
    // control (verified by the auth specs' getByLabelText queries). The rule
    // can't see that association statically on a generic component.
    // eslint-disable-next-line jsx-a11y/label-has-associated-control
    <label
      data-slot="label"
      className={cn('flex items-center gap-2 text-sm font-medium leading-none select-none', className)}
      {...props}
    />
  );
}

export { Label };
