import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { TotpEnrollment } from '@deckhand/contracts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { setupPasskey, setupTotpBegin, setupTotpFinish } from './auth-api';

type Step = 'passkey' | 'totp';

// First-run setup (AC1): register a passkey (creates the single operator + issues
// the session), then enroll + confirm TOTP. `resumeAtTotp` is set when an
// operator already registered a passkey but never confirmed TOTP — they return
// authenticated-but-incomplete and resume at the TOTP step (no re-registration).
// Calm-instrument voice — literal, no cheer (UX-DR23).
export function SetupFlow({
  onComplete,
  resumeAtTotp = false,
}: {
  onComplete: () => void;
  resumeAtTotp?: boolean;
}): React.JSX.Element {
  const [step, setStep] = useState<Step>(resumeAtTotp ? 'totp' : 'passkey');
  const [email, setEmail] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailId = useId();
  const codeId = useId();

  // On the TOTP step without enrollment material (i.e. a resume), fetch it.
  // State is only set in the async resolution (react-hooks set-state-in-effect).
  useEffect(() => {
    if (step === 'totp' && !enrollment) {
      setupTotpBegin()
        .then(setEnrollment)
        .catch((err) => setError((err as Error).message));
    }
  }, [step, enrollment]);

  async function submitPasskey(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await setupPasskey(email);
      setEnrollment(await setupTotpBegin());
      setStep('totp');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitTotp(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await setupTotpFinish(code);
      onComplete();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        First-run setup. This deployment has no operator yet — register your passkey and a
        one-time-code fallback. Only one operator can be created.
      </p>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {step === 'passkey' ? (
        <form onSubmit={(e) => void submitPasskey(e)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={emailId}>Operator email</Label>
            <Input
              id={emailId}
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Registering passkey…' : 'Register passkey'}
          </Button>
        </form>
      ) : (
        <form onSubmit={(e) => void submitTotp(e)} className="flex flex-col gap-4">
          <p className="text-sm">
            Add this secret to your authenticator app, then enter the current 6-digit code to
            confirm.
          </p>
          {enrollment ? (
            <code className="text-mono break-all rounded-md bg-muted px-3 py-2" data-testid="totp-secret">
              {enrollment.secret}
            </code>
          ) : null}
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
            {busy ? 'Confirming…' : 'Confirm and finish setup'}
          </Button>
        </form>
      )}
    </div>
  );
}
