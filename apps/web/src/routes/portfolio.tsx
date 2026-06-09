import { PlusIcon } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/layout/surface';

// FR-18 cross-project portfolio board lands in Epic 3; the shell renders its
// empty state until then. Host/project registration lives on Settings, so the
// onboarding CTA routes there (the button was previously inert — no onClick).
export function PortfolioRoute(): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <Surface title="Portfolio">
      <EmptyState
        title="No projects yet."
        action={{
          label: 'Register a host',
          icon: PlusIcon,
          onClick: () => void navigate({ to: '/settings' }),
        }}
      />
    </Surface>
  );
}
