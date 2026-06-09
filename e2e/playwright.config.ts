import { defineConfig, devices } from '@playwright/test';

// Cross-app end-to-end harness (Playwright). Kept out of the default CI `test`
// task; run explicitly via `pnpm --filter @deckhand/e2e test:e2e`.
//
// Story 1.4 adds operator auth, so the e2e now drives BOTH the web app and the
// Control Plane. Prerequisites for a live run (documented in the story):
//   1. A Postgres 16 (pgvector) reachable at DATABASE_URL below — e.g.
//      `podman run -d --name deckhand-e2e-db -p 5432:5432 \
//        -e POSTGRES_USER=deckhand -e POSTGRES_PASSWORD=deckhand \
//        -e POSTGRES_DB=deckhand pgvector/pgvector:pg16`
//   2. A FRESH schema with migrations applied (the auth journey does first-run
//      setup, which is single-use): `DATABASE_URL=... pnpm --filter @deckhand/db db:deploy`
// The Control Plane webServer waits on /health (200 only once the DB is ready).
const WEB_PORT = 5173;
const API_PORT = 3000;
const BASE_URL = `http://localhost:${WEB_PORT}`;
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://deckhand:deckhand@localhost:5432/deckhand?schema=public';
// Ephemeral 32-byte key generated per e2e run (override via E2E_AUTH_ENCRYPTION_KEY); never a real secret.
const AUTH_ENCRYPTION_KEY =
  process.env.E2E_AUTH_ENCRYPTION_KEY ??
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
export const STORAGE_STATE = '.auth/operator.json';

export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: BASE_URL },
  projects: [
    // The auth journey runs first; it does first-run setup and saves an
    // authenticated storageState that the shell smoke reuses.
    { name: 'auth', testMatch: /auth\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'shell',
      testMatch: /shell\.spec\.ts/,
      dependencies: ['auth'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      // Secure API journey (Story 1.5): reuses the authenticated operator session
      // for token management, and bare bearer clients for the scoped-token paths.
      name: 'api',
      testMatch: /api\.spec\.ts/,
      dependencies: ['auth'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      // Host & multi-project registry journey (Story 1.6): operator registers a
      // host, binds projects, and unknown-host binding is refused.
      name: 'registry',
      testMatch: /registry\.spec\.ts/,
      dependencies: ['auth'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      // Stage 0 (Story 2.4): boot a REAL Per-Host Agent against the e2e Control
      // Plane (register host + project, mint token, dial in). `teardown` kills it
      // after the terminal journey. Requires node-pty's native binary (installed).
      name: 'agent-setup',
      testMatch: /agent-setup\.spec\.ts/,
      dependencies: ['auth'],
      teardown: 'agent-teardown',
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      name: 'agent-teardown',
      testMatch: /agent-teardown\.spec\.ts/,
    },
    {
      // Interactive web terminal journey (Story 2.4): spawn a session on the live
      // agent, attach the browser terminal, round-trip I/O, reattach, terminate.
      name: 'terminal',
      testMatch: /terminal\.spec\.ts/,
      dependencies: ['agent-setup'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      // Hook-gating journey (Story 2.5): drive a gated tool call from the browser
      // through the full AR-17 path — approve, deny, always-allow — on the live agent.
      name: 'hook-gating',
      testMatch: /hook-gating\.spec\.ts/,
      dependencies: ['agent-setup'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
    {
      // Remote-desktop journey (Story 2.6): self-contained — boots its OWN
      // VNC-advertising agent + a fake VNC server, then verifies the inset noVNC
      // pane renders beside the terminal and connects over the agent-brokered relay.
      name: 'remote-desktop',
      testMatch: /remote-desktop\.spec\.ts/,
      dependencies: ['auth'],
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
    },
  ],
  webServer: [
    {
      // Run the COMPILED control plane: NestJS DI needs emitDecoratorMetadata,
      // which the esbuild-based `dev` (tsx) script cannot emit. tsc does.
      command: `pnpm --filter @deckhand/control-plane build && node ../apps/control-plane/dist/main.js`,
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        DATABASE_URL,
        AUTH_ENCRYPTION_KEY,
        RP_ID: 'localhost',
        RP_ORIGIN: BASE_URL,
        HOST: '127.0.0.1',
        PORT: String(API_PORT),
        NODE_ENV: 'development',
      },
    },
    {
      command: `pnpm --filter @deckhand/web dev --port ${WEB_PORT} --strictPort`,
      url: BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
