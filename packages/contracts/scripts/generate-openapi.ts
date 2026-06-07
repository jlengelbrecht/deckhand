// Regenerates the committed OpenAPI document from the Zod source of truth.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPENAPI_FILENAME, buildOpenApiDocument, serializeOpenApiDocument } from '../src/openapi.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = join(pkgRoot, OPENAPI_FILENAME);
writeFileSync(outPath, serializeOpenApiDocument(buildOpenApiDocument()), 'utf8');
console.log(`✔ Wrote ${OPENAPI_FILENAME}`);
