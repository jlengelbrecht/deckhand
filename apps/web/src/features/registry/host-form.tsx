import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCreateHost } from './use-registry';

// Register-host form (UX-DR17). Calm-instrument voice: validation states the
// constraint plainly; a server refusal (e.g. duplicate name, 409) is surfaced
// verbatim from the RFC 9457 detail, never hidden (AC3). Inline (not a portal)
// so it stays simple + fully keyboard/SR accessible (UX-DR22).
export function HostForm({
  onDone,
  onCancel,
}: {
  onDone: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { register, pending, error } = useCreateHost();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const nameId = useId();
  const addressId = useId();
  const errorId = useId();

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!name.trim()) {
      setValidation('Host name is required.');
      return;
    }
    if (!address.trim()) {
      setValidation('Host address is required.');
      return;
    }
    setValidation(null);
    try {
      await register({ name: name.trim(), address: address.trim() });
      onDone();
    } catch {
      // Server refusal surfaced via `error` below.
    }
  }

  const message = validation ?? error;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" aria-label="Register a host">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>Host name</Label>
        <Input
          id={nameId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="dev-vm-1"
          autoComplete="off"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={addressId}>Address</Label>
        <Input
          id={addressId}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="10.0.0.5"
          autoComplete="off"
        />
      </div>
      {message ? (
        <p id={errorId} role="alert" aria-live="polite" className="text-destructive text-sm">
          {message}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          Register host
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
