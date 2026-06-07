import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed host/project registry migration (Story 1.6).
// The three tables are mutable + deletable (register/edit/deregister) so the
// runtime role gets SELECT/INSERT/UPDATE/DELETE (no TRUNCATE/TRIGGER). Live grant
// behaviour is verified against a Postgres 16 container in the e2e gate (Task 8).
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const regDir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_host_project_registry'));

const raw = regDir ? readFileSync(join(migrationsDir, regDir, 'migration.sql'), 'utf8') : '';
// Assert against executable SQL only — strip `--` comment lines so explanatory
// prose can't trip the guards.
const sql = raw
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('host_project_registry migration', () => {
  it('exists and sorts after the api_tokens migration', () => {
    expect(regDir).toBeDefined();
    expect(regDir! > '20260607040000_api_tokens').toBe(true);
  });

  it('creates all three registry tables', () => {
    expect(sql).toMatch(/CREATE TABLE "hosts"/);
    expect(sql).toMatch(/CREATE TABLE "projects"/);
    expect(sql).toMatch(/CREATE TABLE "project_hosts"/);
  });

  it('enforces name uniqueness per operator on hosts and projects', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX "hosts_operator_id_name_key" ON "hosts"\("operator_id", "name"\)/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "projects_operator_id_name_key" ON "projects"\("operator_id", "name"\)/);
  });

  it('binds project_hosts uniquely and FKs both sides', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX "project_hosts_project_id_host_id_key" ON "project_hosts"\("project_id", "host_id"\)/);
    expect(sql).toMatch(/FOREIGN KEY \("project_id"\) REFERENCES "projects"\("id"\)/);
    expect(sql).toMatch(/FOREIGN KEY \("host_id"\) REFERENCES "hosts"\("id"\)/);
  });

  it('cascades bindings from a deleted project but restricts deleting a bound host', () => {
    expect(sql).toMatch(/FOREIGN KEY \("project_id"\) REFERENCES "projects"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/FOREIGN KEY \("host_id"\) REFERENCES "hosts"\("id"\) ON DELETE RESTRICT/);
  });

  it('grants the runtime role full DML (incl. DELETE) but never TRUNCATE', () => {
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON "hosts" TO deckhand_app/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON "projects" TO deckhand_app/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON "project_hosts" TO deckhand_app/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
  });
});
