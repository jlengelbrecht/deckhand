import { useNavigate } from '@tanstack/react-router';
import { AuthScreen } from '@/features/auth/auth-screen';
import { LoginFlow } from '@/features/auth/login-flow';

export function LoginRoute(): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <AuthScreen title="Sign in to Deckhand">
      <LoginFlow onComplete={() => void navigate({ to: '/portfolio' })} />
    </AuthScreen>
  );
}
