import { describe, expect, it, vi } from 'vitest';
import { runHookBridge, hookOutput, type HookBridgeDeps } from './hook-bridge.js';

function makeDeps(over: Partial<HookBridgeDeps> = {}): { deps: HookBridgeDeps; out: () => string } {
  let written = '';
  const deps: HookBridgeDeps = {
    readStdin: () => Promise.resolve(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })),
    env: { DECKHAND_HOOK_SOCK: '/run/hooks.sock', DECKHAND_SESSION_ID: 'ses_x', DECKHAND_HOOK_NONCE: 'n' },
    sendRequest: vi.fn(() => Promise.resolve(`${JSON.stringify({ decision: 'approve' })}\n`)),
    writeStdout: (s) => (written += s),
    ...over,
  };
  return { deps, out: () => written };
}

describe('hook-bridge (Story 2.5)', () => {
  it('forwards the tool call and emits an ALLOW decision on approve', async () => {
    const { deps, out } = makeDeps();
    await runHookBridge(deps);

    expect(deps.sendRequest).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((deps.sendRequest as ReturnType<typeof vi.fn>).mock.calls[0]![1].trim());
    expect(payload).toEqual({ deckhandSessionId: 'ses_x', nonce: 'n', toolName: 'Bash', toolInput: { command: 'ls' } });

    const decision = JSON.parse(out());
    expect(decision.hookSpecificOutput.permissionDecision).toBe('allow');
    expect(decision.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  });

  it('emits a DENY decision (with reason) on deny', async () => {
    const { deps, out } = makeDeps({
      sendRequest: () => Promise.resolve(`${JSON.stringify({ decision: 'deny', reason: 'nope' })}\n`),
    });
    await runHookBridge(deps);
    const decision = JSON.parse(out());
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decision.hookSpecificOutput.permissionDecisionReason).toBe('nope');
  });

  it('FAIL-CLOSED: a socket error denies', async () => {
    const { deps, out } = makeDeps({ sendRequest: () => Promise.reject(new Error('ECONNREFUSED')) });
    await runHookBridge(deps);
    const decision = JSON.parse(out());
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decision.hookSpecificOutput.permissionDecisionReason).toMatch(/failed closed/);
  });

  it('FAIL-CLOSED: a malformed reply denies', async () => {
    const { deps, out } = makeDeps({ sendRequest: () => Promise.resolve('not json\n') });
    await runHookBridge(deps);
    expect(JSON.parse(out()).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('FAIL-CLOSED: missing hook env denies without calling the socket', async () => {
    const sendRequest = vi.fn();
    const { deps, out } = makeDeps({ env: {}, sendRequest });
    await runHookBridge(deps);
    expect(sendRequest).not.toHaveBeenCalled();
    expect(JSON.parse(out()).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('hookOutput shapes Claude Code PreToolUse JSON', () => {
    expect(JSON.parse(hookOutput('deny', 'r'))).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'r' },
    });
  });
});
