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

  it('derives the terminal-ingest URL from the connect URL when not configured (Story 2.4)', () => {
    const result = validateEnv(GOOD);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.controlPlaneTerminalWsUrl).toBe(
      'wss://deckhand.example/api/v1/agents/terminal',
    );
  });

  it('honors an explicit CONTROL_PLANE_TERMINAL_WS_URL and validates it as ws(s)', () => {
    const ok = validateEnv({ ...GOOD, CONTROL_PLANE_TERMINAL_WS_URL: 'wss://edge.example/term' });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.env.controlPlaneTerminalWsUrl).toBe('wss://edge.example/term');

    const bad = validateEnv({ ...GOOD, CONTROL_PLANE_TERMINAL_WS_URL: 'https://nope' });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.message).toContain('CONTROL_PLANE_TERMINAL_WS_URL');
  });

  it('derives the desktop-ingest URL + defaults VNC target, no capability by default (Story 2.6)', () => {
    const result = validateEnv(GOOD);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.controlPlaneDesktopWsUrl).toBe(
      'wss://deckhand.example/api/v1/agents/remote-desktop',
    );
    expect(result.env.vncTarget).toBe('127.0.0.1:5900');
    expect(result.env.remoteDesktopType).toBeUndefined();
  });

  it('honors an explicit remote-desktop config (Story 2.6)', () => {
    const ok = validateEnv({
      ...GOOD,
      DECKHAND_REMOTE_DESKTOP_TYPE: 'vnc',
      DECKHAND_VNC_TARGET: '127.0.0.1:5901',
      CONTROL_PLANE_DESKTOP_WS_URL: 'wss://edge.example/rdesk',
    });
    expect(ok.success).toBe(true);
    if (!ok.success) return;
    expect(ok.env.remoteDesktopType).toBe('vnc');
    expect(ok.env.vncTarget).toBe('127.0.0.1:5901');
    expect(ok.env.controlPlaneDesktopWsUrl).toBe('wss://edge.example/rdesk');
  });

  it('rejects an unknown remote-desktop type and a non-ws desktop URL (Story 2.6)', () => {
    const badType = validateEnv({ ...GOOD, DECKHAND_REMOTE_DESKTOP_TYPE: 'spice' });
    expect(badType.success).toBe(false);
    if (!badType.success) expect(badType.message).toContain('DECKHAND_REMOTE_DESKTOP_TYPE');

    const badUrl = validateEnv({ ...GOOD, CONTROL_PLANE_DESKTOP_WS_URL: 'https://nope' });
    expect(badUrl.success).toBe(false);
    if (!badUrl.success) expect(badUrl.message).toContain('CONTROL_PLANE_DESKTOP_WS_URL');
  });

  it('rejects a malformed VNC target so the broker never dials a NaN port (Story 2.6)', () => {
    // A non-numeric/out-of-range port would make `net.connect` throw at dial time.
    for (const bad of ['127.0.0.1:', '127.0.0.1:notaport', 'host:70000', '127.0.0.1:0']) {
      const result = validateEnv({ ...GOOD, DECKHAND_VNC_TARGET: bad });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.message).toContain('DECKHAND_VNC_TARGET');
    }
  });

  it('accepts a bare host (defaults the VNC port) and an explicit host:port (Story 2.6)', () => {
    const bare = validateEnv({ ...GOOD, DECKHAND_VNC_TARGET: 'vnc.internal' });
    expect(bare.success).toBe(true);
    const explicit = validateEnv({ ...GOOD, DECKHAND_VNC_TARGET: '10.0.0.9:5901' });
    expect(explicit.success).toBe(true);
  });

  it('defaults the hook-gating runtime dir + socket path + bridge command (Story 2.5)', () => {
    const result = validateEnv(GOOD);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.env.runtimeDir).toMatch(/\.deckhand[/\\]run$/);
    // The socket defaults to <runtimeDir>/hooks.sock when not explicitly set.
    expect(result.env.hookSocketPath).toBe(`${result.env.runtimeDir}/hooks.sock`);
    expect(result.env.hookBridgeCommand.length).toBeGreaterThan(0);
  });

  it('honors an explicit AGENT_HOOK_SOCKET_PATH (Story 2.5)', () => {
    const result = validateEnv({ ...GOOD, AGENT_HOOK_SOCKET_PATH: '/var/run/deckhand.sock' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.env.hookSocketPath).toBe('/var/run/deckhand.sock');
  });

  it('defaults the approval fail-closed bounds and coerces overrides (Story 2.5)', () => {
    const def = validateEnv(GOOD);
    expect(def.success).toBe(true);
    if (!def.success) return;
    expect(def.env.approvalNoConsumerMs).toBe(10_000);
    expect(def.env.approvalClaimTimeoutMs).toBe(300_000);

    const over = validateEnv({
      ...GOOD,
      AGENT_APPROVAL_NO_CONSUMER_MS: '2500',
      AGENT_APPROVAL_CLAIM_TIMEOUT_MS: '60000',
    });
    expect(over.success).toBe(true);
    if (!over.success) return;
    expect(over.env.approvalNoConsumerMs).toBe(2_500);
    expect(over.env.approvalClaimTimeoutMs).toBe(60_000);
  });

  it('rejects a non-positive approval bound (Story 2.5)', () => {
    const result = validateEnv({ ...GOOD, AGENT_APPROVAL_NO_CONSUMER_MS: '0' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.message).toContain('AGENT_APPROVAL_NO_CONSUMER_MS');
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
