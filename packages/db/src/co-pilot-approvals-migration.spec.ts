import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed co-pilot hook-gating migration (Story 2.5).
// session_approvals + always_allow_rules are MUTABLE working tables (the
// immutable decision record lives in audit_log_entries), so they get DML but NO
// insert-only trigger and NO TRUNCATE. Least-privilege: session_approvals gets
// SELECT/INSERT/UPDATE only (the runtime never DELETEs an approval — resolution is
// an UPDATE), while always_allow_rules also gets DELETE for the future revoke UI.
// Live grant behaviour is verified against a Postgres 16 container in the e2e gate.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const dir = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .find((name) => name.endsWith('_co_pilot_approvals'));

const raw = dir ? readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8') : '';
const sql = raw
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('co-pilot approvals migration', () => {
  it('exists and sorts after the session_ended_at migration', () => {
    expect(dir).toBeDefined();
    expect(dir! > '20260608120000_session_ended_at').toBe(true);
  });

  it('adds the sessions.blocked_reason column', () => {
    expect(sql).toMatch(/ALTER TABLE "sessions" ADD COLUMN "blocked_reason" TEXT/);
  });

  it('creates session_approvals with its indexes and pending default', () => {
    expect(sql).toMatch(/CREATE TABLE "session_approvals"/);
    expect(sql).toMatch(/"status" TEXT NOT NULL DEFAULT 'pending'/);
    expect(sql).toMatch(/CREATE INDEX "idx_session_approvals_session_id" ON "session_approvals"\("session_id"\)/);
    expect(sql).toMatch(
      /CREATE INDEX "idx_session_approvals_session_id_status" ON "session_approvals"\("session_id", "status"\)/,
    );
  });

  it('creates always_allow_rules deduped by its composite match key', () => {
    expect(sql).toMatch(/CREATE TABLE "always_allow_rules"/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "uq_always_allow_rules_key" ON "always_allow_rules"\("operator_id", "project_id", "tool_name", "rule_signature"\)/,
    );
  });

  it('cascades approvals from sessions and rules from projects', () => {
    expect(sql).toMatch(
      /ALTER TABLE "session_approvals" ADD CONSTRAINT[\s\S]*FOREIGN KEY \("session_id"\) REFERENCES "sessions"\("id"\) ON DELETE CASCADE/,
    );
    expect(sql).toMatch(
      /ALTER TABLE "always_allow_rules" ADD CONSTRAINT[\s\S]*FOREIGN KEY \("project_id"\) REFERENCES "projects"\("id"\) ON DELETE CASCADE/,
    );
  });

  it('also cascades both tables from the operator (referential integrity on operator_id)', () => {
    expect(sql).toMatch(
      /ALTER TABLE "session_approvals" ADD CONSTRAINT[\s\S]*FOREIGN KEY \("operator_id"\) REFERENCES "operators"\("id"\) ON DELETE CASCADE/,
    );
    expect(sql).toMatch(
      /ALTER TABLE "always_allow_rules" ADD CONSTRAINT[\s\S]*FOREIGN KEY \("operator_id"\) REFERENCES "operators"\("id"\) ON DELETE CASCADE/,
    );
    expect(sql).toMatch(/CREATE INDEX "idx_session_approvals_operator_id" ON "session_approvals"\("operator_id"\)/);
  });

  it('grants least-privilege DML: no DELETE on session_approvals, DELETE on rules, never TRUNCATE, no insert-only trigger', () => {
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON "session_approvals" TO deckhand_app/i);
    // session_approvals must NOT be granted DELETE (resolution is an UPDATE).
    expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*ON "session_approvals"/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON "always_allow_rules" TO deckhand_app/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
    expect(sql).not.toMatch(/CREATE TRIGGER/i);
  });
});
