// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The brand token layer is CSS-first (Tailwind v4 @theme). jsdom does not resolve
// CSS custom properties from a stylesheet via getComputedStyle, so we assert the
// token SSOT against the CSS source directly — this guards the exact DESIGN.md
// values, light/dark parity, and the "action color is never a state color" rule
// (AC1) deterministically. Contrast itself is pre-verified in DESIGN.md (-700
// light step) and exercised live in the Playwright shell smoke.
const css = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8');

/** Extract a flat (no nested braces) CSS block body by selector. */
function block(selector: string): string {
  const re = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`);
  const m = css.match(re);
  if (!m?.[1]) throw new Error(`CSS block not found: ${selector}`);
  return m[1];
}

/** Read a custom-property value from a block body. */
function token(body: string, name: string): string | undefined {
  const m = body.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  return m?.[1]?.trim().toLowerCase();
}

const root = (): string => block(':root');
const dark = (): string => block('.dark');

const LIGHT = {
  '--primary': '#2563eb',
  '--primary-foreground': '#ffffff',
  '--running': '#0e7490',
  '--running-foreground': '#ffffff',
  '--awaiting': '#b45309',
  '--awaiting-foreground': '#ffffff',
  '--success': '#15803d',
  '--success-foreground': '#ffffff',
} as const;

const DARK = {
  '--primary': '#5b8def',
  '--primary-foreground': '#0a1733',
  '--running': '#22d3ee',
  '--running-foreground': '#04222b',
  '--awaiting': '#fbbf24',
  '--awaiting-foreground': '#241701',
  '--success': '#4ade80',
  '--success-foreground': '#04220f',
} as const;

describe('brand tokens (DESIGN.md SSOT)', () => {
  it('Action Azure + state ramp resolve to the exact light-mode hexes', () => {
    const r = root();
    for (const [name, value] of Object.entries(LIGHT)) {
      expect(token(r, name), `${name} (light)`).toBe(value);
    }
  });

  it('Action Azure + state ramp resolve to the exact dark-mode hexes', () => {
    const d = dark();
    for (const [name, value] of Object.entries(DARK)) {
      expect(token(d, name), `${name} (dark)`).toBe(value);
    }
  });

  it('light + dark are at parity — every brand token exists in both modes', () => {
    const r = root();
    const d = dark();
    for (const name of Object.keys(LIGHT)) {
      expect(token(r, name), `${name} present in :root`).toBeDefined();
      expect(token(d, name), `${name} present in .dark`).toBeDefined();
    }
  });

  it('keeps shadcn destructive in both modes (one red, not redefined as brand)', () => {
    expect(token(root(), '--destructive'), 'destructive (light)').toBeDefined();
    expect(token(dark(), '--destructive'), 'destructive (dark)').toBeDefined();
  });

  it('never uses the action color to convey lifecycle state (AC1 hard rule)', () => {
    const r = root();
    const action = token(r, '--primary');
    for (const state of ['--running', '--awaiting', '--success'] as const) {
      expect(token(r, state), `${state} must differ from --primary`).not.toBe(action);
    }
    const darkAction = token(dark(), '--primary');
    for (const state of ['--running', '--awaiting', '--success'] as const) {
      expect(token(dark(), state), `${state} (dark) must differ from --primary`).not.toBe(
        darkAction,
      );
    }
  });

  it('maps the state ramp to Tailwind utility colors (bg-running, text-awaiting, …)', () => {
    for (const c of [
      '--color-running',
      '--color-awaiting',
      '--color-success',
      '--color-primary',
    ]) {
      expect(css).toMatch(new RegExp(`${c}\\s*:`));
    }
  });

  it('defines the radius scale (sm 6 / md 8 / lg 12) and self-hosted Geist fonts', () => {
    expect(css).toMatch(/--radius-sm\s*:\s*6px/);
    expect(css).toMatch(/--radius-md\s*:\s*8px/);
    expect(css).toMatch(/--radius-lg\s*:\s*12px/);
    expect(css.toLowerCase()).toContain('geist variable');
    expect(css.toLowerCase()).toContain('geist mono variable');
  });

  it('defines the display / display-sm / mono type roles', () => {
    expect(css).toMatch(/text-display\b/);
    expect(css).toMatch(/text-display-sm\b/);
    expect(css).toMatch(/text-mono\b/);
  });
});
