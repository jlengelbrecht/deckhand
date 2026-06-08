import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

// A routed surface. The `display` title is focused on mount so a screen reader
// announces the surface on navigation (AC4 / UX-DR22). tabIndex=-1 makes the
// heading programmatically focusable without adding it to the Tab order. The id
// is generated (useId) so two surfaces overlapping during a transition can't
// collide on a shared id.
export function Surface({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): React.JSX.Element {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-6">
      <h1 id={titleId} ref={headingRef} tabIndex={-1} className="text-display outline-none">
        {title}
      </h1>
      {children}
    </section>
  );
}
