import { PlusIcon } from 'lucide-react';
import { useState } from 'react';
import type { HostSummary, ProjectSummary } from '@deckhand/contracts';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { HostForm } from './host-form';
import { ProjectForm } from './project-form';
import { ReachabilityPill } from './reachability-pill';
import { useDeleteHost, useDeleteProject, useHosts, useProjects } from './use-registry';

function HostCard({ host }: { host: HostSummary }): React.JSX.Element {
  const { remove, pending, error } = useDeleteHost();
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>{host.name}</CardTitle>
          <span className="text-mono text-muted-foreground text-xs">{host.id}</span>
        </div>
        <ReachabilityPill reachability={host.reachability} />
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-sm">
        <span className="text-mono text-muted-foreground">{host.address}</span>
        <span className="text-muted-foreground">
          {host.agentId ? `Agent: ${host.agentId}` : 'No agent yet'}
        </span>
        <div className="pt-2">
          <Button
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() => void remove(host.id).catch(() => undefined)}
          >
            Remove
          </Button>
        </div>
        {error ? (
          <p role="alert" aria-live="polite" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ProjectCard({ project }: { project: ProjectSummary }): React.JSX.Element {
  const { remove, pending, error } = useDeleteProject();
  return (
    <Card>
      <CardHeader className="flex flex-col gap-1">
        <CardTitle>{project.name}</CardTitle>
        <span className="text-mono text-muted-foreground text-xs">{project.id}</span>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-sm">
        <span className="text-mono text-muted-foreground">{project.repoUrl}</span>
        <span className="text-muted-foreground">Framework: {project.framework}</span>
        <span className="text-mono text-muted-foreground text-xs">
          {project.hostIds.join(', ')}
        </span>
        <div className="pt-2">
          <Button
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() => void remove(project.id).catch(() => undefined)}
          >
            Remove
          </Button>
        </div>
        {error ? (
          <p role="alert" aria-live="polite" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Host & multi-project registry surface (FR-3, UX-DR17). Staged empty-state
 * onboarding (UX-DR13): no hosts → "Register a host"; hosts but no projects →
 * "Bind a project". Calm-instrument voice throughout. Literal machine values
 * (ids, addresses, repo URLs) render in mono.
 */
export function RegistryView(): React.JSX.Element {
  const { hosts, loading: hostsLoading } = useHosts();
  const { projects, loading: projectsLoading } = useProjects();
  const [hostFormOpen, setHostFormOpen] = useState(false);
  const [projectFormOpen, setProjectFormOpen] = useState(false);

  if (hostsLoading || projectsLoading) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  // Onboarding step 1: no hosts → register a host (UX-DR13).
  if (hosts.length === 0) {
    return hostFormOpen ? (
      <HostForm onDone={() => setHostFormOpen(false)} onCancel={() => setHostFormOpen(false)} />
    ) : (
      <EmptyState
        title="No hosts registered yet."
        action={{ label: 'Register a host', icon: PlusIcon, onClick: () => setHostFormOpen(true) }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <section aria-label="Hosts" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-medium">Hosts</h2>
          {!hostFormOpen ? (
            <Button size="sm" onClick={() => setHostFormOpen(true)}>
              <PlusIcon aria-hidden="true" />
              Register a host
            </Button>
          ) : null}
        </div>
        {hostFormOpen ? (
          <HostForm onDone={() => setHostFormOpen(false)} onCancel={() => setHostFormOpen(false)} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {hosts.map((host) => (
              <HostCard key={host.id} host={host} />
            ))}
          </div>
        )}
      </section>

      <section aria-label="Projects" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-medium">Projects</h2>
          {projects.length > 0 && !projectFormOpen ? (
            <Button size="sm" onClick={() => setProjectFormOpen(true)}>
              <PlusIcon aria-hidden="true" />
              Bind a project
            </Button>
          ) : null}
        </div>
        {projectFormOpen ? (
          <ProjectForm
            hosts={hosts}
            onDone={() => setProjectFormOpen(false)}
            onCancel={() => setProjectFormOpen(false)}
          />
        ) : projects.length === 0 ? (
          <EmptyState
            title="No projects yet."
            action={{
              label: 'Bind a project',
              icon: PlusIcon,
              onClick: () => setProjectFormOpen(true),
            }}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
