import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed api_tokens migration (Story 1.5). The table
// is mutable (issue/validate/revoke) and the runtime role gets SELECT/INSERT/
// UPDATE but no DELETE/TRUNCATE/TRIGGER. Live grant behaviour is verified with
// podman compose (Task 10).
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const tokenDir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_api_tokens'));

const raw = tokenDir ? readFileSync(join(migrationsDir, tokenDir, 'migration.sql'), 'utf8') : '';
// Assert against executable SQL only — strip `--` comment lines so explanatory
// prose (which legitimately mentions DELETE/TRUNCATE) can't trip the guards.
const sql = raw
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('api_tokens migration', () => {
  it('exists and sorts after the auth migration', () => {
    expect(tokenDir).toBeDefined();
    expect(tokenDir! > '20260607000000_auth').toBe(true);
  });

  it('creates the api_tokens table with a unique token_hash and operator FK', () => {
    expect(sql).toMatch(/CREATE TABLE "api_tokens"/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "api_tokens_token_hash_key" ON "api_tokens"\("token_hash"\)/);
    expect(sql).toMatch(/FOREIGN KEY \("operator_id"\) REFERENCES "operators"\("id"\)/);
  });

  it('grants the runtime role SELECT/INSERT/UPDATE only (no DELETE/TRUNCATE)', () => {
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON "api_tokens" TO deckhand_app/i);
    expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*ON "api_tokens"/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
  });
});
