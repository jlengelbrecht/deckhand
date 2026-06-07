import { LayoutGridIcon, ListChecksIcon, SettingsIcon, SquareTerminalIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

// The four shell destinations (UX-DR19). Order is the reading/Tab order.
export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/portfolio', label: 'Portfolio', icon: LayoutGridIcon },
  { to: '/sessions', label: 'Sessions', icon: SquareTerminalIcon },
  { to: '/decisions', label: 'Decisions', icon: ListChecksIcon },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];
