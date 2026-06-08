// Regenerates the OpenAPI document from the Zod source of truth and publishes
// it to both the contracts package (consumed by the web client codegen) and
// docs/api/ (the §12 OSS integration deliverable).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPENAPI_FILENAME, buildOpenApiDocument, serializeOpenApiDocument } from '../src/openapi.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(pkgRoot, '..', '..');
const docsApiDir = join(repoRoot, 'docs', 'api');

const serialized = serializeOpenApiDocument(buildOpenApiDocument());

writeFileSync(join(pkgRoot, OPENAPI_FILENAME), serialized, 'utf8');
mkdirSync(docsApiDir, { recursive: true });
writeFileSync(join(docsApiDir, OPENAPI_FILENAME), serialized, 'utf8');

console.log(`✔ Wrote ${OPENAPI_FILENAME} (contracts + docs/api)`);
