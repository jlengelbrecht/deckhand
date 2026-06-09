import '@testing-library/jest-dom/vitest';
import * as axeMatchers from 'vitest-axe/matchers';
import { beforeEach, expect } from 'vitest';

// Register the axe matcher (toHaveNoViolations) at runtime. Types are merged
// separately in vitest-axe.d.ts (vitest 3 ignores vitest-axe's own ambient
// augmentation). Note: axe color-contrast rules need real rendered colors,
// which jsdom does not compute — those are covered by the verified design
// tokens + the Playwright shell smoke. jsdom-axe still enforces roles, names,
// labels, and ARIA.
expect.extend(axeMatchers);

// Isolation: the in-memory shim persists for the whole worker, so reset the
// theme state between tests to prevent cross-test bleed (a theme write in one
// test leaking into another's ThemeProvider).
beforeEach(() => {
  // Skip in the node environment (e.g. the CSS-source token spec) — no DOM.
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.clear();
  } catch {
    /* no storage in this env */
  }
  document.documentElement.classList.remove('dark');
});

// jsdom 29 does not provision Web Storage, so components that use
// window.localStorage (e.g. ThemeProvider) have nothing to call against under
// test. Install a minimal in-memory Storage shim. Browser/production code uses
// the real API — this only fills the jsdom gap.
if (typeof window !== 'undefined' && !window.localStorage) {
  const store = new Map<string, string>();
  const mem = {
    get length(): number {
      return store.size;
    },
    clear: (): void => store.clear(),
    getItem: (key: string): string | null => (store.has(key) ? store.get(key)! : null),
    key: (index: number): string | null => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string): void => {
      store.delete(key);
    },
    setItem: (key: string, value: string): void => {
      store.set(key, String(value));
    },
  } as unknown as Storage;
  Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
}

// jsdom does not implement ResizeObserver; the terminal pane (Story 2.4) uses it
// to re-fit xterm. A no-op shim is enough — tests drive resize explicitly.
if (typeof globalThis !== 'undefined' && typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

// jsdom does not implement matchMedia; default to "no preference". Tests that
// care about prefers-color-scheme override window.matchMedia themselves.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}
