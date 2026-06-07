// Contract-drift gate (AC4): regenerate the OpenAPI doc from the Zod schemas
// and fail if it differs from the committed file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPENAPI_FILENAME, buildOpenApiDocument, serializeOpenApiDocument } from '../src/openapi.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const filePath = join(pkgRoot, OPENAPI_FILENAME);

const expected = serializeOpenApiDocument(buildOpenApiDocument());
let actual: string;
try {
  actual = readFileSync(filePath, 'utf8');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    console.error(
      `✖ Committed ${OPENAPI_FILENAME} not found. Run \`pnpm --filter @deckhand/contracts generate:openapi\` and commit it.`,
    );
    process.exit(1);
  }
  throw error;
}

if (actual !== expected) {
  console.error(
    `✖ OpenAPI contract drift: ${OPENAPI_FILENAME} is out of sync with the Zod schemas in packages/contracts (the single source of truth).`,
  );
  console.error('  Fix: run `pnpm --filter @deckhand/contracts generate:openapi` and commit the result.');
  process.exit(1);
}

console.log('✔ OpenAPI surface matches the Zod source of truth.');
