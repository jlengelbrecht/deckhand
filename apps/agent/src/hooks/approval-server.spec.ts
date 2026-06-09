import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { id } from '@deckhand/contracts';
import { ApprovalServer, MAX_SOCKET_PATH_BYTES, describeTool } from './approval-server.js';

let seq = 0;
const tmpSocket = (): string => join(tmpdir(), `deckhand-approval-${process.pid}-${seq++}.sock`);

describe('describeTool — summary + canonical match signature (Story 2.5)', () => {
  it('matches an MCP tool by name (signature empty → always-allow the tool)', () => {
    expect(describeTool('mcp__github__create_pr', {})).toEqual({
      summary: 'mcp__github__create_pr',
      signature: '',
    });
  });

  it('matches Bash by exact command', () => {
    expect(describeTool('Bash', { command: 'npm test' })).toEqual({
      summary: 'Bash: `npm test`',
      signature: 'npm test',
    });
  });

  it('matches Edit/Write by file path', () => {
    expect(describeTool('Edit', { file_path: 'src/a.ts' })).toEqual({
      summary: 'Edit: src/a.ts',
      signature: 'src/a.ts',
    });
  });

  it('falls back to canonical JSON for other tools', () => {
    const out = describeTool('Glob', { pattern: '**/*.ts' });
    expect(out.summary).toBe('Glob');
    expect(out.signature).toBe(JSON.stringify({ pattern: '**/*.ts' }));
  });

  it('truncates a huge command to the contract caps (bounded, not schema-rejected)', () => {
    const huge = 'a'.repeat(20_000);
    const out = describeTool('Bash', { command: huge });
    // Both fields fit their caps and the PendingApproval schema accepts them.
    expect(out.summary.length).toBeLessThanOrEqual(8_192);
    expect(out.signature.length).toBeLessThanOrEqual(8_192);
    expect(out.summary.endsWith('…')).toBe(true);
    expect(out.signature.endsWith('…')).toBe(true);
  });
});

describe('ApprovalServer registry (Story 2.5)', () => {
  const sessionId = id.session.generate();

  it('denies immediately when the session/nonce does not verify (fail-closed)', async () => {
    const server = new ApprovalServer({ verifySession: () => false });
    await expect(
      server.requestApproval({ deckhandSessionId: sessionId, nonce: 'x', toolName: 'Bash', toolInput: {} }),
    ).resolves.toEqual({ decision: 'deny', reason: expect.stringMatching(/unrecognized session/) });
  });

  it('registers a pending, hands it to a long-poll, and settles on resolve', async () => {
    const server = new ApprovalServer({ verifySession: () => true, randomId: () => id.approval.generate() });
    const decision = server.requestApproval({
      deckhandSessionId: sessionId,
      nonce: 'n',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
    });
    expect(server.size).toBe(1);

    const pending = await server.takePending(1_000);
    expect(pending?.sessionId).toBe(sessionId);
    expect(server.resolve(pending!.approvalId, 'approve')).toEqual({ applied: true });
    await expect(decision).resolves.toEqual({ decision: 'approve', reason: undefined });
    expect(server.size).toBe(0);
  });

  it('takePending parks until a request arrives, then returns it', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    const waiting = server.takePending(1_000);
    server.requestApproval({ deckhandSessionId: sessionId, nonce: 'n', toolName: 'Read', toolInput: {} });
    const pending = await waiting;
    expect(pending?.toolName).toBe('Read');
  });

  it('takePending resolves null on timeout', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    await expect(server.takePending(1)).resolves.toBeNull();
  });

  it('fail-closes a pending with no consumer after noConsumerMs', async () => {
    vi.useFakeTimers();
    try {
      const server = new ApprovalServer({ verifySession: () => true, noConsumerMs: 50 });
      const decision = server.requestApproval({
        deckhandSessionId: sessionId,
        nonce: 'n',
        toolName: 'Bash',
        toolInput: { command: 'rm -rf /' },
      });
      vi.advanceTimersByTime(60);
      await expect(decision).resolves.toEqual({
        decision: 'deny',
        reason: expect.stringMatching(/control plane unreachable/),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolve is idempotent for an unknown id', () => {
    const server = new ApprovalServer({ verifySession: () => true });
    expect(server.resolve(id.approval.generate(), 'deny')).toEqual({ applied: false });
  });

  it('fail-closes a CLAIMED-but-unresolved pending after claimTimeoutMs and reaps it (no leak)', async () => {
    vi.useFakeTimers();
    try {
      const server = new ApprovalServer({ verifySession: () => true, noConsumerMs: 999_999, claimTimeoutMs: 50 });
      const decision = server.requestApproval({
        deckhandSessionId: sessionId,
        nonce: 'n',
        toolName: 'Bash',
        toolInput: { command: 'rm -rf /' },
      });
      // The CP claims it (long-poll) but never resolves — the no-consumer bound is
      // swapped for the claim backstop, which then fail-closes and deletes it.
      const pending = await server.takePending(1_000);
      expect(pending).not.toBeNull();
      expect(server.size).toBe(1);
      vi.advanceTimersByTime(60);
      await expect(decision).resolves.toEqual({
        decision: 'deny',
        reason: expect.stringMatching(/not resolved in time/),
      });
      expect(server.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains in-flight pendings as deny on stop (no hang on shutdown)', async () => {
    const server = new ApprovalServer({ verifySession: () => true, noConsumerMs: 999_999 });
    const decision = server.requestApproval({
      deckhandSessionId: sessionId,
      nonce: 'n',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
    });
    expect(server.size).toBe(1);
    await server.stop();
    await expect(decision).resolves.toEqual({
      decision: 'deny',
      reason: expect.stringMatching(/shutting down/),
    });
    expect(server.size).toBe(0);
  });
});

describe('ApprovalServer Unix socket (Story 2.5)', () => {
  it('serves a bridge request end-to-end over a real socket', async () => {
    const server = new ApprovalServer({ verifySession: () => true, noConsumerMs: 5_000 });
    const socketPath = tmpSocket();
    await server.start(socketPath);
    try {
      // The "bridge": connect, send a request line, read the decision line.
      const replyPromise = new Promise<string>((resolve, reject) => {
        const c = connect(socketPath);
        let buf = '';
        c.setEncoding('utf8');
        c.on('connect', () =>
          c.write(
            `${JSON.stringify({ deckhandSessionId: id.session.generate(), nonce: 'n', toolName: 'Bash', toolInput: { command: 'ls' } })}\n`,
          ),
        );
        c.on('data', (d: string) => {
          buf += d;
          if (buf.includes('\n')) resolve(buf.trim());
        });
        c.on('error', reject);
      });

      // Drain it as the CP would, then approve.
      const pending = await server.takePending(1_000);
      server.resolve(pending!.approvalId, 'approve', 'ok');

      const reply = JSON.parse(await replyPromise);
      expect(reply).toEqual({ decision: 'approve', reason: 'ok' });
    } finally {
      await server.stop();
    }
  });

  it('denies a malformed request line (fail-closed)', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    const socketPath = tmpSocket();
    await server.start(socketPath);
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const c = connect(socketPath);
        let buf = '';
        c.setEncoding('utf8');
        c.on('connect', () => c.write('not json\n'));
        c.on('data', (d: string) => {
          buf += d;
          if (buf.includes('\n')) resolve(buf.trim());
        });
        c.on('error', reject);
      });
      expect(JSON.parse(reply).decision).toBe('deny');
    } finally {
      await server.stop();
    }
  });

  it('denies a request line with a non-string nonce (fail-closed, symmetric boundary check)', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    const socketPath = tmpSocket();
    await server.start(socketPath);
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const c = connect(socketPath);
        let buf = '';
        c.setEncoding('utf8');
        c.on('connect', () =>
          c.write(
            `${JSON.stringify({ deckhandSessionId: id.session.generate(), toolName: 'Bash', toolInput: {} })}\n`,
          ),
        );
        c.on('data', (d: string) => {
          buf += d;
          if (buf.includes('\n')) resolve(buf.trim());
        });
        c.on('error', reject);
      });
      const parsed = JSON.parse(reply);
      expect(parsed.decision).toBe('deny');
      expect(parsed.reason).toMatch(/malformed/);
    } finally {
      await server.stop();
    }
  });

  it('tightens the bound socket file to owner-only (0600)', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    const socketPath = tmpSocket();
    await server.start(socketPath);
    try {
      const mode = statSync(socketPath).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      await server.stop();
    }
  });

  it('rejects an over-long socket path with an actionable error (no cryptic kernel error)', async () => {
    const server = new ApprovalServer({ verifySession: () => true });
    const longPath = join(tmpdir(), 'x'.repeat(MAX_SOCKET_PATH_BYTES + 10) + '.sock');
    await expect(server.start(longPath)).rejects.toThrow(/too long/);
  });

  it('routes a late server error to onError instead of crashing (post-bind)', async () => {
    const onError = vi.fn();
    const server = new ApprovalServer({ verifySession: () => true, onError });
    const socketPath = tmpSocket();
    await server.start(socketPath);
    try {
      // Emulate a runtime server-level error after a clean bind — without the
      // persistent handler this would be an unhandled 'error' event (process crash).
      (server as unknown as { server: { emit: (e: string, err: Error) => void } }).server.emit(
        'error',
        new Error('socket vanished'),
      );
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    } finally {
      await server.stop();
    }
  });
});
