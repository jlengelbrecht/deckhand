import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

// Centered, shell-less layout for the auth surfaces (/login, /setup). The
// `display` heading is focused on mount so a screen reader announces the screen
// (UX-DR22), matching the Surface pattern used inside the shell.
export function AuthScreen({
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
    <main className="flex min-h-svh items-center justify-center p-6">
      <section aria-labelledby={titleId} className="flex w-full max-w-sm flex-col gap-6">
        <h1 id={titleId} ref={headingRef} tabIndex={-1} className="text-display outline-none">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}
