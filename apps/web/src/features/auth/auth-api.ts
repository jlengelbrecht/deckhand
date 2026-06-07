import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import type { AuthSession, TotpEnrollment } from '@deckhand/contracts';

// The Secure API client (generated from OpenAPI) + TanStack Query land in Story
// 1.5. Auth is the bootstrap that must exist first, so it uses plain fetch over
// the same-origin proxy (see vite.config.ts). 1.5 migrates these calls to the
// generated client; the surface here is the seam.

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = (await res.json()) as { detail?: string; title?: string };
      message = body.detail ?? body.title ?? message;
    } catch {
      // non-JSON error body — keep the status text
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function post<T = void>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Current auth + first-run state. */
export const getSession = (): Promise<AuthSession> => request<AuthSession>('/auth/session');

/** First-run passkey registration (creates the single operator). */
export async function setupPasskey(email: string): Promise<void> {
  const options = await post<PublicKeyCredentialCreationOptionsJSON>('/auth/setup/passkey/begin', {
    email,
  });
  const response = await startRegistration({ optionsJSON: options });
  await post('/auth/setup/passkey/finish', { email, response });
}

/** Begin TOTP enrollment — returns the otpauth URI + secret to display once. */
export const setupTotpBegin = (): Promise<TotpEnrollment> =>
  post<TotpEnrollment>('/auth/setup/totp/begin');

/** Confirm TOTP enrollment with a live code; issues the session on success. */
export const setupTotpFinish = (code: string): Promise<void> =>
  post('/auth/setup/totp/finish', { code });

/** Passkey login → server-side session cookie. */
export async function loginPasskey(): Promise<void> {
  const options = await post<PublicKeyCredentialRequestOptionsJSON>('/auth/login/passkey/begin');
  const response = await startAuthentication({ optionsJSON: options });
  await post('/auth/login/passkey/finish', { response });
}

/** TOTP fallback login → server-side session cookie. */
export const loginTotp = (code: string): Promise<void> => post('/auth/login/totp', { code });

/** Revoke the current session (sign-out). */
export const logout = (): Promise<void> => post('/auth/logout');
