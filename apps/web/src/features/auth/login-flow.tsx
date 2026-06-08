import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loginPasskey, loginTotp } from './auth-api';

type Mode = 'passkey' | 'totp';

// Login (AC3): passkey primary, TOTP fallback ("Use a code instead"). Calm,
// literal copy; every failure states its reason (UX-DR23).
export function LoginFlow({ onComplete }: { onComplete: () => void }): React.JSX.Element {
  const [mode, setMode] = useState<Mode>('passkey');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeId = useId();

  async function withBusy(action: () => Promise<void>): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await action();
      onComplete();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submitTotp(event: FormEvent): void {
    event.preventDefault();
    void withBusy(() => loginTotp(code));
  }

  return (
    <div className="flex flex-col gap-6">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {mode === 'passkey' ? (
        <div className="flex flex-col gap-3">
          <Button type="button" disabled={busy} onClick={() => void withBusy(loginPasskey)}>
            {busy ? 'Waiting for passkey…' : 'Sign in with passkey'}
          </Button>
          <Button type="button" variant="link" onClick={() => setMode('totp')}>
            Use a code instead
          </Button>
        </div>
      ) : (
        <form onSubmit={submitTotp} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={codeId}>Authenticator code</Label>
            <Input
              id={codeId}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Verifying…' : 'Sign in with code'}
          </Button>
          <Button type="button" variant="link" onClick={() => setMode('passkey')}>
            Use a passkey instead
          </Button>
        </form>
      )}
    </div>
  );
}
