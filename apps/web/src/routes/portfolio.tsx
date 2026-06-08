import { PlusIcon } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/layout/surface';

// FR-18 cross-project portfolio board lands in Epic 3; the shell renders its
// empty state until then.
export function PortfolioRoute(): React.JSX.Element {
  return (
    <Surface title="Portfolio">
      <EmptyState title="No projects yet." action={{ label: 'Register a host', icon: PlusIcon }} />
    </Surface>
  );
}
