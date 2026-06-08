import { useId, useState } from 'react';
import type { HostSummary } from '@deckhand/contracts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCreateProject } from './use-registry';

// Bind-project form (UX-DR17). Binds to a repo, a Framework (BMad in v1), and one
// or more registered hosts (checkboxes). Calm-instrument validation; server
// refusals (unknown host 400, duplicate name 409) surfaced verbatim (AC3).
export function ProjectForm({
  hosts,
  onDone,
  onCancel,
}: {
  hosts: HostSummary[];
  onDone: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { bind, pending, error } = useCreateProject();
  const [name, setName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [hostIds, setHostIds] = useState<string[]>([]);
  const [validation, setValidation] = useState<string | null>(null);
  const nameId = useId();
  const repoId = useId();
  const errorId = useId();

  function toggleHost(hostId: string): void {
    setHostIds((current) =>
      current.includes(hostId) ? current.filter((h) => h !== hostId) : [...current, hostId],
    );
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!name.trim()) {
      setValidation('Project name is required.');
      return;
    }
    if (!repoUrl.trim()) {
      setValidation('Repository URL is required.');
      return;
    }
    if (hostIds.length === 0) {
      setValidation('Select at least one host where this project will run.');
      return;
    }
    setValidation(null);
    try {
      await bind({ name: name.trim(), repoUrl: repoUrl.trim(), framework: 'bmad', hostIds });
      onDone();
    } catch {
      // Server refusal surfaced via `error` below.
    }
  }

  const message = validation ?? error;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" aria-label="Bind a project">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>Project name</Label>
        <Input
          id={nameId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="glycemicgpt"
          autoComplete="off"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={repoId}>Repository URL</Label>
        <Input
          id={repoId}
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          placeholder="https://github.com/you/repo.git"
          autoComplete="off"
        />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-sm font-medium">Framework</legend>
        <p className="text-muted-foreground text-sm">BMad — planning-artifact-driven (v1)</p>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Hosts</legend>
        {hosts.length === 0 ? (
          <p className="text-muted-foreground text-sm">Register a host first.</p>
        ) : (
          hosts.map((host) => {
            const id = `host-${host.id}`;
            return (
              <label key={host.id} htmlFor={id} className="flex items-center gap-2 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  checked={hostIds.includes(host.id)}
                  onChange={() => toggleHost(host.id)}
                />
                <span>{host.name}</span>
                <span className="text-mono text-muted-foreground text-xs">{host.id}</span>
              </label>
            );
          })
        )}
      </fieldset>
      {message ? (
        <p id={errorId} role="alert" aria-live="polite" className="text-destructive text-sm">
          {message}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          Bind project
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
