// Auth cryptography helpers (Story 1.4, AR-5/AR-6). Pure functions — no DI — so
// they are trivially unit-testable.
//
// - The TOTP secret is symmetric material we must recover to compute expected
//   codes, so it is ENCRYPTED at rest with AES-256-GCM (authenticated) under the
//   operator AUTH_ENCRYPTION_KEY. (The architecture's libsodium/age envelope is
//   the v2 BYOAI concern; node:crypto GCM is the v1 choice.)
// - The operator session cookie carries a high-entropy opaque secret; only its
//   SHA-256 hash is stored, mirroring the AR-6 scoped-token model so lookups are
//   constant-shape and the raw value is never persisted.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

/** Decode + validate the 32-byte AES key from its base64 env value. */
function keyFrom(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('AUTH_ENCRYPTION_KEY must decode to exactly 32 bytes');
  }
  return key;
}

/** Encrypt UTF-8 plaintext → `iv:tag:ciphertext` (each base64). */
export function encryptSecret(plaintext: string, keyBase64: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, keyFrom(keyBase64), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** Decrypt an `iv:tag:ciphertext` blob; throws if the GCM tag does not verify. */
export function decryptSecret(encoded: string, keyBase64: string): string {
  const [ivB64, tagB64, ctB64] = encoded.split(':');
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new Error('Malformed encrypted secret');
  }
  const decipher = createDecipheriv(ALGO, keyFrom(keyBase64), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

/** A new opaque session secret for the cookie (URL-safe, 256 bits). */
export function generateSessionSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 of a token, hex — what is stored for the cookie value (never the raw). */
export function hashToken(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}
