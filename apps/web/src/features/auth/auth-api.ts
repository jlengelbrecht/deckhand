import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import type { AuthSession, TotpEnrollment } from '@deckhand/contracts';
import { api } from '@/lib/api/client';

// Auth over the generated Secure API client (AC4): types come from the OpenAPI
// contract, transport is openapi-fetch. The WebAuthn ceremony blobs are owned by
// the WebAuthn spec / `@simplewebauthn/browser` and stay opaque on the wire.

interface ProblemLike {
  detail?: string;
  title?: string;
}

/** Unwrap an openapi-fetch result → data, or throw the RFC 9457 detail/title. */
async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok || error !== undefined) {
    const problem = error as ProblemLike | undefined;
    throw new Error(problem?.detail ?? problem?.title ?? response.statusText);
  }
  return data as T;
}

/** Current auth + first-run state. */
export const getSession = (): Promise<AuthSession> =>
  unwrap<AuthSession>(api.GET('/auth/session'));

/** First-run passkey registration (creates the single operator). */
export async function setupPasskey(email: string): Promise<void> {
  const options = await unwrap<Record<string, unknown>>(
    api.POST('/auth/setup/passkey/begin', { body: { email } }),
  );
  const response = await startRegistration({
    optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
  });
  await unwrap(
    api.POST('/auth/setup/passkey/finish', {
      body: { email, response } as Record<string, unknown>,
    }),
  );
}

/** Begin TOTP enrollment — returns the otpauth URI + secret to display once. */
export const setupTotpBegin = (): Promise<TotpEnrollment> =>
  unwrap<TotpEnrollment>(api.POST('/auth/setup/totp/begin'));

/** Confirm TOTP enrollment with a live code; completes setup on success. */
export async function setupTotpFinish(code: string): Promise<void> {
  await unwrap(api.POST('/auth/setup/totp/finish', { body: { code } }));
}

/** Passkey login → server-side session cookie. */
export async function loginPasskey(): Promise<void> {
  const options = await unwrap<Record<string, unknown>>(
    api.POST('/auth/login/passkey/begin'),
  );
  const response = await startAuthentication({
    optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  await unwrap(
    api.POST('/auth/login/passkey/finish', { body: { response } as Record<string, unknown> }),
  );
}

/** TOTP fallback login → server-side session cookie. */
export async function loginTotp(code: string): Promise<void> {
  await unwrap(api.POST('/auth/login/totp', { body: { code } }));
}

/** Revoke the current session (sign-out). */
export async function logout(): Promise<void> {
  await unwrap(api.POST('/auth/logout'));
}
