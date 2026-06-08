import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { STORAGE_STATE } from '../playwright.config';

// Operator auth end-to-end (Story 1.4). Drives a REAL WebAuthn ceremony via the
// CDP virtual authenticator — the one thing the unit/integration suites mock.
// Runs serially on a FRESH database (first-run setup is single-use).
test.describe.configure({ mode: 'serial' });

function totp(secret: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
}
const currentStep = (): number => Math.floor(Date.now() / 1000 / 30);

/** Wait until the TOTP time-step advances past `prev` so a code isn't a replay. */
async function waitForNewStep(prev: number): Promise<void> {
  while (currentStep() <= prev) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

// AC2 at the HTTP layer: the global guard's 401 is unit-tested (auth.guard.spec)
// and the operator-facing gate is exercised by the web journey below (signed-out
// access to /portfolio → /login). 1.4 has no protected *API* route to probe (all
// existing endpoints are intentionally public: /health + the auth bootstrap);
// the first protected API routes arrive with the Secure API in Story 1.5.

test('operator auth journey: setup, gating, passkey + TOTP login, sign-out (AC1–AC4)', async ({
  browser,
}) => {
  test.setTimeout(120_000); // includes a wait for the TOTP window to roll over

  const context = await browser.newContext();
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send('WebAuthn.enable');
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  // 1. Fresh deployment: a protected surface routes to first-run setup (AC1/AC2).
  await page.goto('/portfolio');
  await expect(page.getByRole('heading', { level: 1, name: 'Set up Deckhand' })).toBeVisible();

  // 2. First-run setup: passkey (virtual authenticator) + TOTP enrollment (AC1).
  await page.getByLabel('Operator email').fill('operator@example.com');
  await page.getByRole('button', { name: /register passkey/i }).click();
  const secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').trim();
  expect(secret.length).toBeGreaterThan(0);
  const enrollStep = currentStep();
  await page.getByLabel('Authenticator code').fill(totp(secret).generate());
  await page.getByRole('button', { name: /confirm and finish/i }).click();

  // 3. Lands authenticated on the Portfolio shell (AC1/AC3).
  await expect(page.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible();
  await expect(page.getByTestId('operator-email')).toHaveText('operator@example.com');

  // 4. Sign out → login; a protected surface stays gated (AC4/AC2).
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Deckhand' })).toBeVisible();
  await page.goto('/portfolio');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Deckhand' })).toBeVisible();

  // 5. Second operator cannot self-register: /setup redirects to login (AC1).
  await page.goto('/setup');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Deckhand' })).toBeVisible();

  // 6. Passkey login (same authenticator) → Portfolio (AC3).
  await page.getByRole('button', { name: /sign in with passkey/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible();

  // 7. Sign out, then TOTP fallback login with a fresh code (AC3).
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Deckhand' })).toBeVisible();
  await waitForNewStep(enrollStep); // avoid the replay guard
  await page.getByRole('button', { name: /use a code instead/i }).click();
  await page.getByLabel('Authenticator code').fill(totp(secret).generate());
  await page.getByRole('button', { name: /sign in with code/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible();

  // Persist the (now valid) authenticated session for the shell smoke project.
  mkdirSync(dirname(STORAGE_STATE), { recursive: true });
  await context.storageState({ path: STORAGE_STATE });

  await context.close();
});
