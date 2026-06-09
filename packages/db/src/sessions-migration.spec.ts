import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed coding-session migration (Story 2.2). The
// sessions table is mutable (spawn → running/failed → terminate), so the runtime
// role gets SELECT/INSERT/UPDATE/DELETE (no TRUNCATE/TRIGGER). Live grant
// behaviour is verified against a Postgres 16 container in the e2e gate.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const sessDir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_sessions'));

const raw = sessDir ? readFileSync(join(migrationsDir, sessDir, 'migration.sql'), 'utf8') : '';
const sql = raw
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('sessions migration', () => {
  it('exists and sorts after the host_project_registry migration', () => {
    expect(sessDir).toBeDefined();
    expect(sessDir! > '20260607060000_host_project_registry').toBe(true);
  });

  it('creates the sessions table with its indexes', () => {
    expect(sql).toMatch(/CREATE TABLE "sessions"/);
    expect(sql).toMatch(/CREATE INDEX "idx_sessions_operator_id" ON "sessions"\("operator_id"\)/);
    expect(sql).toMatch(/CREATE INDEX "idx_sessions_project_id" ON "sessions"\("project_id"\)/);
    expect(sql).toMatch(/CREATE INDEX "idx_sessions_host_id" ON "sessions"\("host_id"\)/);
  });

  it('cascades from operator/project but restricts deleting a host with sessions', () => {
    expect(sql).toMatch(/FOREIGN KEY \("operator_id"\) REFERENCES "operators"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/FOREIGN KEY \("project_id"\) REFERENCES "projects"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/FOREIGN KEY \("host_id"\) REFERENCES "hosts"\("id"\) ON DELETE RESTRICT/);
  });

  it('grants the runtime role full DML (incl. DELETE) but never TRUNCATE', () => {
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON "sessions" TO deckhand_app/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
  });

  it('defaults status to spawning', () => {
    expect(sql).toMatch(/"status" TEXT NOT NULL DEFAULT 'spawning'/);
  });
});
