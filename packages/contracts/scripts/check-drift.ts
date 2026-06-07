// Contract-drift gate (AC4): regenerate the OpenAPI doc from the Zod schemas
// and fail if either published copy (the contracts package + the docs/api OSS
// deliverable) differs from it.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPENAPI_FILENAME, buildOpenApiDocument, serializeOpenApiDocument } from '../src/openapi.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(pkgRoot, '..', '..');

const expected = serializeOpenApiDocument(buildOpenApiDocument());

const copies = [
  { label: 'packages/contracts/openapi.json', path: join(pkgRoot, OPENAPI_FILENAME) },
  { label: 'docs/api/openapi.json', path: join(repoRoot, 'docs', 'api', OPENAPI_FILENAME) },
];

for (const { label, path } of copies) {
  let actual: string;
  try {
    actual = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      console.error(
        `✖ ${label} not found. Run \`pnpm --filter @deckhand/contracts generate:openapi\` and commit it.`,
      );
      process.exit(1);
    }
    throw error;
  }

  if (actual !== expected) {
    console.error(
      `✖ OpenAPI contract drift: ${label} is out of sync with the Zod schemas in packages/contracts (the single source of truth).`,
    );
    console.error('  Fix: run `pnpm --filter @deckhand/contracts generate:openapi` and commit the result.');
    process.exit(1);
  }
}

console.log('✔ OpenAPI surface matches the Zod source of truth (contracts + docs/api).');
