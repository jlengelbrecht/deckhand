import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed Story 2.3 lifecycle migration. It adds only
// the `ended_at` terminal timestamp — the status vocabulary expansion is a
// contracts-only change (status is a plain TEXT column). No grant change: the
// runtime role's DML on "sessions" was granted in the 2.2 sessions migration and
// ADD COLUMN does not touch table-level grants.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const dir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_session_ended_at'));

const raw = dir ? readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8') : '';
const sql = raw
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('session_ended_at migration', () => {
  it('exists and sorts after the sessions migration', () => {
    expect(dir).toBeDefined();
    expect(dir! > '20260607080000_sessions').toBe(true);
  });

  it('adds the nullable ended_at column', () => {
    expect(sql).toMatch(/ALTER TABLE "sessions" ADD COLUMN "ended_at" TIMESTAMP\(3\)/);
  });

  it('does not re-grant or alter privileges (ADD COLUMN keeps table grants)', () => {
    expect(sql).not.toMatch(/GRANT/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
  });
});
