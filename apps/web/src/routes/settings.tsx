import { PlusIcon } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/layout/surface';

// FR-3 host & project registry lands in Story 1.6; shell renders its empty
// state with the same primary onboarding action as Portfolio.
export function SettingsRoute(): React.JSX.Element {
  return (
    <Surface title="Settings">
      <EmptyState
        title="No hosts registered."
        action={{ label: 'Register a host', icon: PlusIcon }}
      />
    </Surface>
  );
}
