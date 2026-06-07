import { defineConfig } from '@playwright/test';

// Cross-app end-to-end harness (Playwright). No e2e flows exist yet — they are
// added with the surfaces they cover (Epic 1+). Kept out of the default CI
// `test` task; run explicitly via `pnpm --filter @deckhand/e2e test:e2e`.
export default defineConfig({
  testDir: './specs',
  fullyParallel: true,
  reporter: 'list',
});
