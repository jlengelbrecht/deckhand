import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateSessionSecret,
  hashToken,
} from './auth-crypto.js';

const KEY = Buffer.alloc(32, 9).toString('base64');

describe('auth-crypto', () => {
  it('round-trips a TOTP secret through AES-256-GCM', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const encrypted = encryptSecret(secret, KEY);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, KEY)).toBe(secret);
  });

  it('produces a different ciphertext each time (random IV)', () => {
    const a = encryptSecret('same', KEY);
    const b = encryptSecret('same', KEY);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, KEY)).toBe('same');
    expect(decryptSecret(b, KEY)).toBe('same');
  });

  it('rejects a tampered ciphertext (GCM auth tag fails)', () => {
    const encrypted = encryptSecret('secret', KEY);
    const [iv, tag, ct] = encrypted.split(':');
    const flipped = Buffer.from(ct!, 'base64');
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;
    const tampered = [iv, tag, flipped.toString('base64')].join(':');
    expect(() => decryptSecret(tampered, KEY)).toThrow();
  });

  it('fails fast on a wrong-length key', () => {
    expect(() => encryptSecret('x', Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('mints unique high-entropy session secrets', () => {
    const a = generateSessionSecret();
    const b = generateSessionSecret();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
  });

  it('hashes tokens stably and one-way', () => {
    const secret = generateSessionSecret();
    expect(hashToken(secret)).toBe(hashToken(secret));
    expect(hashToken(secret)).not.toBe(secret);
    expect(hashToken(secret)).toMatch(/^[0-9a-f]{64}$/);
  });
});
