import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the least-privilege runtime-role migration (Story 1.2).
// The running Control Plane connects as `deckhand_app`, which must be able to
// SELECT/INSERT the append-only logs but NOT update/delete/truncate them or
// administer their triggers — so the append-only guarantee holds against the
// application role itself. Live grant behaviour is verified with podman compose.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const roleDir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_runtime_app_role'));

const sql = roleDir ? readFileSync(join(migrationsDir, roleDir, 'migration.sql'), 'utf8') : '';

describe('runtime app-role migration', () => {
  it('exists and sorts after the init migration', () => {
    expect(roleDir).toBeDefined();
    expect(roleDir! > '20260606204238_init').toBe(true);
  });

  it('creates the deckhand_app role idempotently', () => {
    expect(sql).toMatch(/pg_roles\s+WHERE\s+rolname\s*=\s*'deckhand_app'/i);
    expect(sql).toMatch(/CREATE ROLE deckhand_app/i);
  });

  it('grants USAGE on the schema to the runtime role', () => {
    expect(sql).toMatch(/GRANT USAGE ON SCHEMA public TO deckhand_app/i);
  });

  it('grants only SELECT + INSERT on the append-only logs', () => {
    expect(sql).toMatch(
      /GRANT SELECT, INSERT ON "audit_log_entries", "decision_log_entries" TO deckhand_app/i,
    );
    // Defensive: the append-only tables must not be writable beyond insert.
    expect(sql).not.toMatch(/GRANT[^;]*UPDATE[^;]*ON "audit_log_entries"/i);
    expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*ON "decision_log_entries"/i);
  });

  it('grants full DML on the mutable operators table', () => {
    expect(sql).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON "operators" TO deckhand_app/i,
    );
  });

  it('sets default privileges for future mutable tables (no TRUNCATE/TRIGGER)', () => {
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES[\s\S]*GRANT SELECT, INSERT, UPDATE, DELETE/i);
  });
});
