import { describe, expect, it } from 'vitest';
import { id } from '@deckhand/contracts';
import { validateEnv } from './env.js';

const GOOD = {
  CONTROL_PLANE_WS_URL: 'wss://deckhand.example/api/v1/agents/connect',
  DECKHAND_AGENT_TOKEN: 'dk_aSecretScopedTokenValue',
  DECKHAND_HOST_ID: id.host.generate(),
};

describe('agent env loader (FR-4, NFR-2)', () => {
  it('parses a complete environment and defaults the log level to info', () => {
    const result = validateEnv(GOOD);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.controlPlaneWsUrl).toBe(GOOD.CONTROL_PLANE_WS_URL);
    expect(result.env.hostId).toBe(GOOD.DECKHAND_HOST_ID);
    expect(result.env.logLevel).toBe('info');
  });

  it('fails fast naming a missing required variable', () => {
    const result = validateEnv({ ...GOOD, DECKHAND_HOST_ID: undefined });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('DECKHAND_HOST_ID');
  });

  it('rejects a non-ws(s) control-plane URL', () => {
    const result = validateEnv({ ...GOOD, CONTROL_PLANE_WS_URL: 'https://nope' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('CONTROL_PLANE_WS_URL');
  });

  it('rejects a token that is not a dk_ secret', () => {
    const result = validateEnv({ ...GOOD, DECKHAND_AGENT_TOKEN: 'nope' });
    expect(result.success).toBe(false);
  });

  it('rejects a host id that is not a host_ ULID', () => {
    const result = validateEnv({ ...GOOD, DECKHAND_HOST_ID: id.session.generate() });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).toContain('DECKHAND_HOST_ID');
  });

  it('NEVER echoes the token value in an error message', () => {
    const secret = 'dk_thisMustNeverAppearInErrors';
    // Force a failure on a different field while a valid-looking secret is present.
    const result = validateEnv({ ...GOOD, DECKHAND_AGENT_TOKEN: secret, CONTROL_PLANE_WS_URL: '' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.message).not.toContain(secret);
  });
});
