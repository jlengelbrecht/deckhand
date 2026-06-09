import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { AGENT_STATE, type AgentState } from '../fixtures/agent-state';

// Interactive web terminal end-to-end (Story 2.4), with the real Per-Host Agent in
// the loop (agent-setup). Proves the whole 2.1–2.4 stack LIVE: spawn a session
// under a node-pty PTY (2.2), attach the browser terminal over the agent-brokered
// raw-WS relay and round-trip input/output (2.4 AC1/AC3), reattach to the live
// buffer after a reload + announce "reattached, live" (AC2), then list + terminate
// (2.3). The session runs the deterministic fake Coding-Agent (echoes lines).
test.describe.configure({ mode: 'serial' });

function agentState(): AgentState {
  return JSON.parse(readFileSync(AGENT_STATE, 'utf8')) as AgentState;
}

test('terminal: spawn → attach → echo → reattach → terminate (AC1–AC4)', async ({ page, request }) => {
  test.setTimeout(60_000);
  const { hostId, projectId } = agentState();

  // 1. Spawn a session on the live agent → it starts the fake Coding-Agent under a
  //    node-pty PTY and reports running (2.2 / AC1 precondition).
  const spawnRes = await request.post('/api/v1/sessions', {
    data: { hostId, projectId, mode: 'normal' },
  });
  expect(spawnRes.status()).toBe(201);
  const session = (await spawnRes.json()) as { id: string; status: string };
  expect(session.id).toMatch(/^ses_/);
  expect(session.status).toBe('running');

  // 2. It is listed (2.3 list).
  const list = await request.get('/api/v1/sessions');
  expect(((await list.json()) as Array<{ id: string }>).some((s) => s.id === session.id)).toBe(true);

  // 3. Attach the browser terminal at /sessions/$id → xterm renders the PTY banner,
  //    proving the agent dial-back + Control-Plane relay + PTY output round-trip.
  await page.goto(`/sessions/${session.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Terminal' })).toBeVisible();
  const terminal = page.getByRole('application', { name: 'Session terminal' });
  await expect(terminal).toBeVisible();
  await expect(page.locator('.xterm-rows')).toContainText('deckhand-fake-agent ready', {
    timeout: 15_000,
  });

  // 4. Type a line → the input rides browser → relay → agent → PTY, and the fake
  //    agent's `echo:` reply rides back to xterm (AC1/AC3 bidirectional stream).
  await terminal.click();
  await page.keyboard.type('ping');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('echo: ping', { timeout: 15_000 });

  // 5. Reattach: reload re-opens the stream → the agent replays the live buffer
  //    (NOT a fresh shell) and the pane announces "reattached, live" (AC2/UX-DR22).
  await page.reload();
  await expect(page.locator('.xterm-rows')).toContainText('deckhand-fake-agent ready', {
    timeout: 15_000,
  });
  await expect(page.locator('[aria-live="polite"]')).toHaveText('reattached, live', {
    timeout: 15_000,
  });

  // 6. Terminate → 204 and the row reaches a terminal state (2.3 / AC4).
  const del = await request.delete(`/api/v1/sessions/${session.id}`);
  expect(del.status()).toBe(204);
  await expect
    .poll(async () => {
      const res = await request.get(`/api/v1/sessions/${session.id}`);
      return ((await res.json()) as { status: string }).status;
    })
    .toBe('terminated');
});
