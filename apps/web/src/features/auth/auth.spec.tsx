import { QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/lib/query';

vi.mock('./auth-api', () => ({
  setupPasskey: vi.fn(() => Promise.resolve()),
  setupTotpBegin: vi.fn(() => Promise.resolve({ otpauthUri: 'otpauth://totp/Deckhand:a@b.com', secret: 'JBSWY3DPEHPK3PXP' })),
  setupTotpFinish: vi.fn(() => Promise.resolve()),
  loginPasskey: vi.fn(() => Promise.resolve()),
  loginTotp: vi.fn(() => Promise.resolve()),
  getSession: vi.fn(() =>
    Promise.resolve({ authenticated: true, setupRequired: false, operator: { id: 'op_1', email: 'a@b.com' } }),
  ),
  logout: vi.fn(() => Promise.resolve()),
}));

import { AuthScreen } from './auth-screen';
import * as api from './auth-api';
import { LoginFlow } from './login-flow';
import { SetupFlow } from './setup-flow';
import { useSession } from './use-session';

describe('SetupFlow (AC1)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('registers a passkey then enrolls + confirms TOTP, then completes', async () => {
    const onComplete = vi.fn();
    const user = userEvent.setup();
    render(<SetupFlow onComplete={onComplete} />);

    await user.type(screen.getByLabelText('Operator email'), 'a@b.com');
    await user.click(screen.getByRole('button', { name: /register passkey/i }));

    expect(api.setupPasskey).toHaveBeenCalledWith('a@b.com');
    // advances to the TOTP step and shows the secret to enroll
    expect(await screen.findByTestId('totp-secret')).toHaveTextContent('JBSWY3DPEHPK3PXP');

    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: /confirm and finish/i }));

    await waitFor(() => expect(api.setupTotpFinish).toHaveBeenCalledWith('123456'));
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('surfaces a setup error with its reason', async () => {
    vi.mocked(api.setupPasskey).mockRejectedValueOnce(new Error('Setup already complete'));
    const user = userEvent.setup();
    render(<SetupFlow onComplete={vi.fn()} />);
    await user.type(screen.getByLabelText('Operator email'), 'a@b.com');
    await user.click(screen.getByRole('button', { name: /register passkey/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Setup already complete');
  });
});

describe('LoginFlow (AC3)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('signs in with a passkey', async () => {
    const onComplete = vi.fn();
    const user = userEvent.setup();
    render(<LoginFlow onComplete={onComplete} />);
    await user.click(screen.getByRole('button', { name: /sign in with passkey/i }));
    await waitFor(() => expect(api.loginPasskey).toHaveBeenCalledOnce());
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('falls back to a TOTP code', async () => {
    const onComplete = vi.fn();
    const user = userEvent.setup();
    render(<LoginFlow onComplete={onComplete} />);
    await user.click(screen.getByRole('button', { name: /use a code instead/i }));
    await user.type(screen.getByLabelText('Authenticator code'), '654321');
    await user.click(screen.getByRole('button', { name: /sign in with code/i }));
    await waitFor(() => expect(api.loginTotp).toHaveBeenCalledWith('654321'));
    expect(onComplete).toHaveBeenCalledOnce();
  });
});

describe('useSession', () => {
  it('loads the current session state', async () => {
    const client = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session?.authenticated).toBe(true);
    expect(result.current.session?.operator?.email).toBe('a@b.com');
  });
});

describe('auth screens accessibility (UX-DR22)', () => {
  it('the login screen has no axe violations', async () => {
    const { container } = render(
      <AuthScreen title="Sign in to Deckhand">
        <LoginFlow onComplete={vi.fn()} />
      </AuthScreen>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('the setup screen has no axe violations', async () => {
    const { container } = render(
      <AuthScreen title="Set up Deckhand">
        <SetupFlow onComplete={vi.fn()} />
      </AuthScreen>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
