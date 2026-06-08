import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

// Deckhand allows exactly ONE modal layer — never a modal on a modal (UX-DR19,
// UX-DR23 "modal stacks > 1" is banned). This context tracks open-overlay depth
// so a surface can refuse to open a second layer. Single-level modals are the
// design rule; this is the guard that keeps it honest.
interface ModalStackValue {
  depth: number;
  /** Whether a NEW modal layer may open (true only at depth 0). */
  canOpen: boolean;
  push: () => void;
  pop: () => void;
}

const ModalStackContext = createContext<ModalStackValue | null>(null);

export function ModalStackProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [depth, setDepth] = useState(0);
  const push = useCallback(() => setDepth((d) => d + 1), []);
  const pop = useCallback(() => setDepth((d) => Math.max(0, d - 1)), []);
  const value = useMemo<ModalStackValue>(
    () => ({ depth, canOpen: depth === 0, push, pop }),
    [depth, push, pop],
  );
  return <ModalStackContext.Provider value={value}>{children}</ModalStackContext.Provider>;
}

export function useModalStack(): ModalStackValue {
  const ctx = useContext(ModalStackContext);
  if (!ctx) throw new Error('useModalStack must be used within a ModalStackProvider');
  return ctx;
}
