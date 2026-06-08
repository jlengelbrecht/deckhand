import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useTheme } from '@/components/theme/theme-provider';
import type { Theme } from '@/components/theme/theme-provider';
import { Button } from '@/components/ui/button';

const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const LABEL: Record<Theme, string> = {
  system: 'Theme: system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};
const ICON = { system: MonitorIcon, light: SunIcon, dark: MoonIcon } as const;

// Minimal theme cycle: system → light → dark → system. The label is literal
// (calm-instrument voice, UX-DR23) and names the current state.
export function ThemeToggle(): React.JSX.Element {
  const { theme, setTheme } = useTheme();
  const Icon = ICON[theme];
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`${LABEL[theme]} — activate to switch`}
      onClick={() => setTheme(NEXT[theme])}
    >
      <Icon className="size-4" aria-hidden="true" />
    </Button>
  );
}
