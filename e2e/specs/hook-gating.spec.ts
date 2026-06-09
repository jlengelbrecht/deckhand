import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { AGENT_STATE, type AgentState } from '../fixtures/agent-state';

// Hook-gating end-to-end (Story 2.5, FR-13 / AR-17), with the real Per-Host Agent
// in the loop (agent-setup). Proves the whole AR-17 callback path LIVE without a
// real `claude`: the fake agent's `gate:` line runs the bundled hook-bridge →
// the Agent's Unix socket → the `awaitApproval` long-poll → the Control Plane →
// the inline browser prompt → REST resolve → `resolveApproval` → the bridge's
// `permissionDecision`. Covers approve (AC2), deny (AC4), always-allow (AC3), and
// the no-per-project-config-edit invariant (AC1). Expiry/TTL fail-closed is
// covered in the Control-Plane unit tests (a 5-min wait is impractical here).
test.describe.configure({ mode: 'serial' });

function agentState(): AgentState {
  return JSON.parse(readFileSync(AGENT_STATE, 'utf8')) as AgentState;
}

async function spawnSession(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const { hostId, projectId } = agentState();
  const res = await request.post('/api/v1/sessions', { data: { hostId, projectId, mode: 'normal' } });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

test('hook gating: approve / deny / always-allow drive the gate from the browser (AC1-AC4)', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const sessionId = await spawnSession(request);

  // Attach the terminal and wait for the fake Coding-Agent banner.
  await page.goto(`/sessions/${sessionId}`);
  const terminal = page.getByRole('application', { name: 'Session terminal' });
  const xterm = page.locator('.xterm-rows');
  await expect(xterm).toContainText('deckhand-fake-agent ready', { timeout: 15_000 });
  const prompt = page.getByRole('group', { name: 'Tool approval required' });

  // Each `gate:` line yields `gate-result#<seq>: <decision>` with a monotonic seq.
  // Asserting the SPECIFIC next seq (not a bare `allow`/`deny`) means each check
  // waits for THIS call's fresh result and can't pass against an earlier line.
  let seq = 0;
  const expectGateResult = async (decision: 'allow' | 'deny'): Promise<void> => {
    seq += 1;
    await expect(xterm).toContainText(`gate-result#${seq}: ${decision}`, { timeout: 15_000 });
  };

  // --- AC2: a gated tool call pauses fail-closed and surfaces an inline prompt ---
  await terminal.click();
  await page.keyboard.type('gate:Bash:npm test');
  await page.keyboard.press('Enter');
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await expect(prompt).toContainText('Bash: `npm test`');

  // Approve → the bridge receives `allow` and the agent proceeds.
  await prompt.getByRole('button', { name: 'Approve' }).click();
  await expectGateResult('allow'); // #1
  await expect(prompt).toBeHidden();

  // --- AC4: a denied gated call is blocked (bridge emits `deny`) and visible ---
  await terminal.click();
  await page.keyboard.type('gate:Bash:rm -rf build');
  await page.keyboard.press('Enter');
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await expect(prompt).toContainText('Bash: `rm -rf build`');
  await prompt.getByRole('button', { name: 'Deny' }).click();
  await expectGateResult('deny'); // #2

  // --- AC3: "always allow this" records a rule; the matching call stops prompting ---
  await terminal.click();
  await page.keyboard.type('gate:Bash:npm run lint');
  await page.keyboard.press('Enter');
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await prompt.getByRole('checkbox').check();
  await prompt.getByRole('button', { name: 'Approve' }).click();
  await expectGateResult('allow'); // #3 — the manual always-allow approve
  await expect(prompt).toBeHidden();

  // The SAME tool call again auto-approves: a FRESH #4 `allow` appears with NO
  // operator interaction (no Approve click) — that can only be the rule hit. The
  // seq guarantees we're matching this re-run's result, not #1/#3's stale line.
  await terminal.click();
  await page.keyboard.type('gate:Bash:npm run lint');
  await page.keyboard.press('Enter');
  await expectGateResult('allow'); // #4 — auto-approved, no prompt shown
  await expect(prompt).toBeHidden();

  // --- AC1: no per-project Coding-Agent config edit — the hook settings live in
  //     the per-session runtime dir, never the project working tree's `.claude/`.
  const { workspaceRoot, projectId } = agentState();
  expect(existsSync(join(workspaceRoot, 'run', sessionId, 'settings.json'))).toBe(true);
  expect(existsSync(join(workspaceRoot, projectId, '.claude'))).toBe(false);

  // Clean up the session.
  expect((await request.delete(`/api/v1/sessions/${sessionId}`)).status()).toBe(204);
});
