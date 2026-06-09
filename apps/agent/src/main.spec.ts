import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeBackoff, createLogger, nextAttempt, redactSecrets, runAgent } from './main.js';

let sockSeq = 0;
const tmpRuntime = (): {
  runtimeDir: string;
  hookSocketPath: string;
  hookBridgeCommand: string;
  approvalNoConsumerMs: number;
  approvalClaimTimeoutMs: number;
} => {
  const runtimeDir = join(tmpdir(), `deckhand-hooks-${process.pid}-${sockSeq++}`);
  return {
    runtimeDir,
    hookSocketPath: join(runtimeDir, 'hooks.sock'),
    hookBridgeCommand: 'node bridge.js',
    approvalNoConsumerMs: 10_000,
    approvalClaimTimeoutMs: 300_000,
  };
};

describe('computeBackoff (NFR-5 reconnect schedule)', () => {
  it('grows exponentially and is capped at 30s', () => {
    // With random()=1 the delay equals the capped base: 1s,2s,4s,…,30s.
    const max = (attempt: number) => computeBackoff(attempt, () => 1);
    expect(max(0)).toBe(1_000);
    expect(max(1)).toBe(2_000);
    expect(max(2)).toBe(4_000);
    expect(max(10)).toBe(30_000); // 1000*2^10 > cap → clamped
    expect(max(50)).toBe(30_000);
  });

  it('applies equal jitter — each delay lands in [base/2, base]', () => {
    expect(computeBackoff(3, () => 0)).toBe(4_000); // half of 8s
    expect(computeBackoff(3, () => 1)).toBe(8_000);
    const mid = computeBackoff(3, () => 0.5);
    expect(mid).toBeGreaterThanOrEqual(4_000);
    expect(mid).toBeLessThanOrEqual(8_000);
  });

  it('never returns a negative delay for attempt 0', () => {
    expect(computeBackoff(0, () => 0)).toBe(500);
  });
});

describe('nextAttempt (backoff reset policy, NFR-5)', () => {
  it('resets to 0 only after a genuinely established session', () => {
    expect(nextAttempt(true, 7)).toBe(0);
  });

  it('keeps climbing while the session never establishes — no tight reconnect loop', () => {
    // An opened-but-never-handshook lifecycle must NOT reset the backoff (the bug
    // that let a mis-handshaking agent hammer the control plane at ~1s).
    expect(nextAttempt(false, 0)).toBe(1);
    expect(nextAttempt(false, 5)).toBe(6);
  });
});

describe('runAgent (reconnect loop, NFR-5)', () => {
  it('logs a failure and returns after one lifecycle when the dial fails (once), never leaking the token', async () => {
    const lines: string[] = [];
    await runAgent(
      {
        controlPlaneWsUrl: 'ws://127.0.0.1:1/api/v1/agents/connect', // refused → pre-open error
        controlPlaneTerminalWsUrl: 'ws://127.0.0.1:1/api/v1/agents/terminal',
        controlPlaneDesktopWsUrl: 'ws://127.0.0.1:1/api/v1/agents/remote-desktop',
        vncTarget: '127.0.0.1:5900',
        agentToken: 'dk_secretTokenValue123',
        hostId: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
        logLevel: 'debug',
        workspaceRoot: '/tmp/deckhand-workspaces',
        codingAgentCmd: 'claude',
        skipPermissionsFlag: '--dangerously-skip-permissions',
        ...tmpRuntime(),
      },
      { once: true, write: (l) => lines.push(l) },
    );

    const joined = lines.join('\n');
    expect(joined).toContain('dialling control plane');
    expect(joined).toContain('connection attempt failed');
    expect(joined).not.toContain('dk_secretTokenValue123'); // secret never logged
  });
});

describe('redactSecrets (NFR-1 — secrets never logged)', () => {
  it('scrubs a dk_ token anywhere in the text', () => {
    expect(redactSecrets('connect failed for dk_abc123DEF.ghi-jkl tail')).toBe(
      'connect failed for dk_[redacted] tail',
    );
  });

  it('scrubs a bearer credential case-insensitively', () => {
    expect(redactSecrets('header Authorization: Bearer sup3r-secret')).toBe(
      'header Authorization: Bearer [redacted]',
    );
  });

  it('leaves non-secret text untouched', () => {
    expect(redactSecrets('host_01JABCDEFGHJKMNPQRSTVWXYZ0 reachable')).toBe(
      'host_01JABCDEFGHJKMNPQRSTVWXYZ0 reachable',
    );
  });
});

describe('createLogger', () => {
  it('emits structured JSON with the correlation id and respects min level', () => {
    const lines: string[] = [];
    const logger = createLogger('info', 'corr-1', (l) => lines.push(l));
    logger.log('debug', 'noisy'); // below info → dropped
    logger.log('info', 'dialling', { url: 'wss://x/api/v1/agents/connect' });
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}');
    expect(entry).toMatchObject({ level: 'info', msg: 'dialling', correlationId: 'corr-1' });
  });

  it('NEVER writes the token, even when one leaks into a field or message', () => {
    const lines: string[] = [];
    const logger = createLogger('debug', 'corr-2', (l) => lines.push(l));
    const token = 'dk_thisIsASecretTokenValue123';
    logger.log('error', `boom while using ${token}`, { authorization: `Bearer ${token}` });
    const joined = lines.join('\n');
    expect(joined).not.toContain(token);
    expect(joined).not.toContain('thisIsASecretTokenValue123');
    expect(joined).toContain('dk_[redacted]');
  });
});
