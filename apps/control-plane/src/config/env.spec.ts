import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://deckhand:deckhand@localhost:5432/deckhand?schema=public',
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
});
