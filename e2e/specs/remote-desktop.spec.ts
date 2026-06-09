import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// Remote-desktop / console-access end-to-end (Story 2.6), with a REAL Per-Host
// Agent that advertises VNC + a deterministic fake VNC server in the loop. Proves
// the whole FR-8 stack LIVE and isolated from the terminal journey: the agent
// declares its `vnc` capability via reportHealth (the host row gains
// `remoteDesktopType: vnc`), the session view renders the inset noVNC pane BESIDE
// the terminal (AC1/AC4), and the agent-brokered raw-WS relay pairs
// browser ⇄ Control-Plane ⇄ agent ⇄ VNC so the pane reaches "connected" — then
// survives a reload (a fresh RFB handshake, AC5). AC3 (pane absent when a host
// has no remote desktop) is covered by the web route unit test.
test.describe.configure({ mode: 'serial' });

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const fakeAgentCmd = resolve(here, '..', 'fixtures', 'fake-agent.mjs');
const fakeVncCmd = resolve(here, '..', 'fixtures', 'fake-vnc-server.mjs');
const VNC_PORT = 5999;

let agentChild: ChildProcess | undefined;
let vncChild: ChildProcess | undefined;

test.afterAll(() => {
  // Kill the detached agent's whole process group, then the VNC server.
  try {
    if (agentChild?.pid) process.kill(-agentChild.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
  try {
    vncChild?.kill('SIGKILL');
  } catch {
    /* already gone */
  }
});

test('remote-desktop: VNC-capable host shows + connects the desktop pane beside the terminal (AC1/AC2/AC4/AC5)', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000); // agent build + dial-in + health poll + VNC round-trip

  // 0. Start the deterministic fake VNC server the agent will proxy.
  vncChild = spawn('node', [fakeVncCmd, String(VNC_PORT)], { stdio: 'ignore' });

  // 1. Register a host + bind a project (the spawn target).
  const hostRes = await request.post('/api/v1/hosts', {
    data: { name: `e2e-rdesk-${Date.now()}`, address: '127.0.0.1' },
  });
  expect(hostRes.status()).toBe(201);
  const host = (await hostRes.json()) as { id: string };

  const projectRes = await request.post('/api/v1/projects', {
    data: {
      name: `e2e-rdesk-${Date.now()}`,
      repoUrl: 'https://github.com/u/repo.git',
      framework: 'bmad',
      hostIds: [host.id],
    },
  });
  expect(projectRes.status()).toBe(201);
  const project = (await projectRes.json()) as { id: string };

  // 2. Mint a token scoped to exactly `agents:connect`.
  const tokenRes = await request.post('/api/v1/tokens', {
    data: { name: `e2e-rdesk-${Date.now()}`, scopes: ['agents:connect'] },
  });
  expect(tokenRes.status()).toBe(201);
  const { token } = (await tokenRes.json()) as { token: string };

  // 3. Build + boot the agent detached, advertising VNC pointed at the fake server.
  execSync('pnpm --filter @deckhand/agent build', { cwd: repoRoot, stdio: 'inherit' });
  chmodSync(fakeAgentCmd, 0o755);
  chmodSync(fakeVncCmd, 0o755);
  const workspaceRoot = mkdtempSync(resolve(tmpdir(), 'deckhand-e2e-rdesk-'));
  const agentLog = openSync(resolve(workspaceRoot, 'agent.log'), 'a');
  agentChild = spawn('node', [resolve(repoRoot, 'apps/agent/dist/main.js')], {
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
      AGENT_RUNTIME_DIR: resolve(workspaceRoot, 'run'),
      AGENT_HOOK_BRIDGE_CMD: `node ${resolve(repoRoot, 'apps/agent/dist/hooks/hook-bridge.js')}`,
      // Story 2.6: advertise the remote-desktop capability + point at the fake VNC.
      DECKHAND_REMOTE_DESKTOP_TYPE: 'vnc',
      DECKHAND_VNC_TARGET: `127.0.0.1:${VNC_PORT}`,
      AGENT_LOG_LEVEL: 'warn',
    },
  });
  agentChild.unref();
  expect(agentChild.pid).toBeDefined();

  // 4. Wait until the host is reachable AND its advertised capability is mirrored
  //    onto the row (`remoteDesktopType: vnc`) — proves the reportHealth path.
  await expect
    .poll(
      async () => {
        const list = await request.get('/api/v1/hosts');
        const hosts = (await list.json()) as Array<{
          id: string;
          reachability: string;
          remoteDesktopType: string | null;
        }>;
        const h = hosts.find((x) => x.id === host.id);
        return `${h?.reachability}:${h?.remoteDesktopType}`;
      },
      { timeout: 60_000, intervals: [500, 1000, 2000] },
    )
    .toBe('reachable:vnc');

  // 5. Spawn a session on the live agent.
  const spawnRes = await request.post('/api/v1/sessions', {
    data: { hostId: host.id, projectId: project.id, mode: 'normal' },
  });
  expect(spawnRes.status()).toBe(201);
  const session = (await spawnRes.json()) as { id: string; status: string };
  expect(session.status).toBe('running');

  // 6. Open the session view → the terminal AND the inset desktop pane render
  //    side by side (AC1/AC4: a pane, not a separate tool).
  await page.goto(`/sessions/${session.id}`);
  await expect(page.getByRole('application', { name: 'Session terminal' })).toBeVisible();
  const desktop = page.getByRole('application', { name: 'Session remote desktop' });
  await expect(desktop).toBeVisible();

  // 7. The desktop stream connects end-to-end (browser ⇄ relay ⇄ agent ⇄ VNC):
  //    the "Connecting…" line clears once the relay pairs (AC2 brokered stream).
  await expect(page.getByText(/connecting to remote desktop/i)).toBeHidden({ timeout: 20_000 });
  await expect(desktop).toBeVisible();

  // 8. Reload → the desktop pane re-attaches with a fresh RFB handshake (AC5): it
  //    is present again and re-connects (no stale canvas, no permanent failure).
  await page.reload();
  const desktop2 = page.getByRole('application', { name: 'Session remote desktop' });
  await expect(desktop2).toBeVisible();
  await expect(page.getByText(/remote desktop unavailable/i)).toBeHidden({ timeout: 20_000 });

  // 9. Terminate.
  const del = await request.delete(`/api/v1/sessions/${session.id}`);
  expect(del.status()).toBe(204);
});
