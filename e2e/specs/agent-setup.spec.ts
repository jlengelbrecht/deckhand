import { execSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { AGENT_STATE } from '../fixtures/agent-state';

// Stage 0 of the Playwright plan (Story 2.4): bring a REAL Per-Host Agent into the
// loop so sessions + the terminal can be verified end-to-end (2.1 register → 2.2
// spawn → 2.4 stream). Reuses the authenticated operator session (storageState) to
// register a host, bind a project, and mint an `agents:connect` token, then boots
// `apps/agent` as a DETACHED child pointed at the e2e Control Plane with a
// deterministic fake Coding-Agent command (fixtures/fake-agent.mjs). The agent +
// its host/project/token are stashed for the terminal spec; `agent-teardown` kills
// the process group afterwards.
test.describe.configure({ mode: 'serial' });

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const fakeAgentCmd = resolve(here, '..', 'fixtures', 'fake-agent.mjs');

test('agent-setup: register host + project, mint token, boot the agent, await reachable', async ({
  request,
}) => {
  test.setTimeout(120_000); // includes the agent build + dial-in + health poll

  // 1. Register a host + bind a project (the spawn target).
  const hostRes = await request.post('/api/v1/hosts', {
    data: { name: `e2e-agent-${Date.now()}`, address: '127.0.0.1' },
  });
  expect(hostRes.status()).toBe(201);
  const host = (await hostRes.json()) as { id: string };

  const projectRes = await request.post('/api/v1/projects', {
    data: {
      name: `e2e-term-${Date.now()}`,
      repoUrl: 'https://github.com/u/repo.git',
      framework: 'bmad',
      hostIds: [host.id],
    },
  });
  expect(projectRes.status()).toBe(201);
  const project = (await projectRes.json()) as { id: string };

  // 2. Mint a token scoped to exactly `agents:connect` (the agent's only authority).
  const tokenRes = await request.post('/api/v1/tokens', {
    data: { name: `e2e-agent-${Date.now()}`, scopes: ['agents:connect'] },
  });
  expect(tokenRes.status()).toBe(201);
  const { token } = (await tokenRes.json()) as { token: string };

  // 3. Build the agent once (plain TS, fast) and boot it detached so it survives
  //    this worker. node-pty's native binary is already installed.
  execSync('pnpm --filter @deckhand/agent build', { cwd: repoRoot, stdio: 'inherit' });
  chmodSync(fakeAgentCmd, 0o755);
  const workspaceRoot = mkdtempSync(resolve(tmpdir(), 'deckhand-e2e-ws-'));

  const agentLog = openSync(resolve(workspaceRoot, 'agent.log'), 'a');
  const child = spawn('node', [resolve(repoRoot, 'apps/agent/dist/main.js')], {
    cwd: repoRoot,
    detached: true,
    stdio: ['ignore', agentLog, agentLog],
    env: {
      ...process.env,
      CONTROL_PLANE_WS_URL: 'ws://127.0.0.1:3000/api/v1/agents/connect',
      DECKHAND_AGENT_TOKEN: token,
      DECKHAND_HOST_ID: host.id,
      AGENT_CODING_AGENT_CMD: fakeAgentCmd,
      AGENT_WORKSPACE_ROOT: workspaceRoot,
      // Story 2.5: per-session runtime dir for the hook socket + the bundled
      // hook-bridge the fake agent invokes to exercise the AR-17 gate path.
      AGENT_RUNTIME_DIR: resolve(workspaceRoot, 'run'),
      AGENT_HOOK_BRIDGE_CMD: `node ${resolve(repoRoot, 'apps/agent/dist/hooks/hook-bridge.js')}`,
      AGENT_LOG_LEVEL: 'warn',
    },
  });
  child.unref();
  expect(child.pid).toBeDefined();

  // 4. Wait until the Control Plane records the host as reachable (the agent dialed
  //    in + the health poll ran). Proves the 2.1 outbound MCP edge live.
  await expect
    .poll(
      async () => {
        const list = await request.get('/api/v1/hosts');
        const hosts = (await list.json()) as Array<{ id: string; reachability: string }>;
        return hosts.find((h) => h.id === host.id)?.reachability;
      },
      { timeout: 60_000, intervals: [500, 1000, 2000] },
    )
    .toBe('reachable');

  // 5. Stash for the terminal spec + teardown.
  mkdirSync(dirname(AGENT_STATE), { recursive: true });
  writeFileSync(
    AGENT_STATE,
    JSON.stringify({ hostId: host.id, projectId: project.id, pid: child.pid, workspaceRoot }, null, 2),
  );
});
