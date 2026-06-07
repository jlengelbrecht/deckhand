import { defineConfig, devices } from '@playwright/test';

// Cross-app end-to-end harness (Playwright). Kept out of the default CI `test`
// task; run explicitly via `pnpm --filter @deckhand/e2e test:e2e`. The shell
// smoke (Story 1.3) drives a real browser to verify what jsdom cannot: real
// breakpoints, real focus, and real computed brand-token colors.
const PORT = 5173;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './specs',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm --filter @deckhand/web dev --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
