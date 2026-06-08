import { RegistryView } from '@/features/registry/registry-view';
import { Surface } from '@/components/layout/surface';

// FR-3 host & project registry (Story 1.6). The Settings surface is the
// Registry: register Dev VMs, bind projects to a repo + host(s) + Framework,
// with staged empty-state onboarding (UX-DR13/UX-DR17).
export function SettingsRoute(): React.JSX.Element {
  return (
    <Surface title="Settings">
      <RegistryView />
    </Surface>
  );
}
