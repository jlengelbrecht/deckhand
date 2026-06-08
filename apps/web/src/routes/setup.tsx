import { useNavigate } from '@tanstack/react-router';
import { AuthScreen } from '@/features/auth/auth-screen';
import { SetupFlow } from '@/features/auth/setup-flow';
import { useSession } from '@/features/auth/use-session';

export function SetupRoute(): React.JSX.Element {
  const { session, loading } = useSession();
  const navigate = useNavigate();
  if (loading) return <AuthScreen title="Set up Deckhand">{null}</AuthScreen>;
  // An authenticated-but-incomplete operator (passkey done, TOTP pending) resumes
  // at the TOTP step instead of re-registering the passkey.
  return (
    <AuthScreen title="Set up Deckhand">
      <SetupFlow
        resumeAtTotp={Boolean(session?.authenticated)}
        onComplete={() => void navigate({ to: '/portfolio' })}
      />
    </AuthScreen>
  );
}
