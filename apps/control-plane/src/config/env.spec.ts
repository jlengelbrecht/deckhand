import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

// A valid 32-byte (base64) auth encryption key — required for TOTP-at-rest.
const VALID_KEY = Buffer.alloc(32, 7).toString('base64');

const base = {
  DATABASE_URL: 'postgresql://deckhand:deckhand@localhost:5432/deckhand?schema=public',
  AUTH_ENCRYPTION_KEY: VALID_KEY,
};

describe('validateEnv', () => {
  it('accepts a minimal valid env and applies host/port/nodeEnv defaults', () => {
    const result = validateEnv(base);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.databaseUrl).toBe(base.DATABASE_URL);
    expect(result.env.host).toBe('127.0.0.1');
    expect(result.env.port).toBe(3000);
    expect(result.env.nodeEnv).toBe('development');
  });

  it('coerces a numeric PORT string to a number', () => {
    const result = validateEnv({ ...base, PORT: '8080' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.port).toBe(8080);
  });

  it('fails and names DATABASE_URL when it is missing', () => {
    const result = validateEnv({});
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('DATABASE_URL');
  });

  it('fails and names PORT when it is non-numeric', () => {
    const result = validateEnv({ ...base, PORT: 'abc' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('PORT');
  });

  it('fails when PORT is out of range', () => {
    const result = validateEnv({ ...base, PORT: '70000' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('PORT');
  });

  it('treats an empty PORT as unset and applies the default (matches compose)', () => {
    const result = validateEnv({ ...base, PORT: '' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.port).toBe(3000);
  });

  it('rejects non-integer PORT forms like "3000.0" and "0x1F"', () => {
    for (const bad of ['3000.0', '0x1F', '12 3']) {
      const result = validateEnv({ ...base, PORT: bad });
      expect(result.success, `expected ${bad} to fail`).toBe(false);
      if (result.success) continue;
      expect(result.message).toContain('PORT');
    }
  });

  it('fails on an unknown NODE_ENV value', () => {
    const result = validateEnv({ ...base, NODE_ENV: 'staging' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('NODE_ENV');
  });

  it('never echoes the DATABASE_URL value in an error message', () => {
    const result = validateEnv({ ...base, PORT: 'abc' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).not.toContain(base.DATABASE_URL);
  });

  // --- Story 1.4 auth config (AR-5) --------------------------------------
  it('exposes WebAuthn + session defaults for dev', () => {
    const result = validateEnv(base);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.rpId).toBe('localhost');
    expect(result.env.rpName).toBe('Deckhand');
    expect(result.env.rpOrigins).toEqual(['http://localhost:5173']);
    expect(result.env.sessionTtlHours).toBe(12);
    expect(result.env.sessionsMaxPerProject).toBe(5);
    expect(result.env.authEncryptionKey).toBe(VALID_KEY);
  });

  it('fails and names AUTH_ENCRYPTION_KEY when it is missing', () => {
    const result = validateEnv({ DATABASE_URL: base.DATABASE_URL });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('AUTH_ENCRYPTION_KEY');
  });

  it('fails when AUTH_ENCRYPTION_KEY does not decode to 32 bytes', () => {
    const result = validateEnv({ ...base, AUTH_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString('base64') });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('AUTH_ENCRYPTION_KEY');
  });

  it('never echoes the AUTH_ENCRYPTION_KEY value in an error message', () => {
    const result = validateEnv({ ...base, PORT: 'abc' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).not.toContain(VALID_KEY);
  });

  it('parses a comma-separated RP_ORIGIN into a list', () => {
    const result = validateEnv({
      ...base,
      RP_ORIGIN: 'https://deck.example.com, https://alt.example.com',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.rpOrigins).toEqual([
      'https://deck.example.com',
      'https://alt.example.com',
    ]);
  });

  it('requires RP_ID/RP_ORIGIN to be set (not localhost) in production', () => {
    const result = validateEnv({ ...base, NODE_ENV: 'production' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('RP_ID');
  });

  it('rejects an RP_ORIGIN that has no real origins after splitting', () => {
    const result = validateEnv({ ...base, RP_ORIGIN: ' , ' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('RP_ORIGIN');
  });

  it('accepts production when RP_ID + RP_ORIGIN are configured', () => {
    const result = validateEnv({
      ...base,
      NODE_ENV: 'production',
      RP_ID: 'deck.example.com',
      RP_ORIGIN: 'https://deck.example.com',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.rpId).toBe('deck.example.com');
  });
});
