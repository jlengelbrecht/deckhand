import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free guard over the committed initial migration (AR-2). Ensures the
// reproducible migration keeps declaring pgvector (dormant) and enforcing the
// append-only invariant at the DB layer, without needing a live database.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const migrationDirs = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const initSql = readFileSync(join(migrationsDir, migrationDirs[0]!, 'migration.sql'), 'utf8');

describe('initial migration', () => {
  it('exists as a single reproducible migration', () => {
    expect(migrationDirs.length).toBeGreaterThanOrEqual(1);
    expect(migrationDirs[0]).toMatch(/_init$/);
  });

  it('declares the pgvector extension (dormant)', () => {
    expect(initSql).toMatch(/CREATE EXTENSION IF NOT EXISTS vector/i);
  });

  it('enforces append-only on audit + decision logs at the DB layer', () => {
    expect(initSql).toMatch(/deckhand_block_mutations/);
    expect(initSql).toMatch(/BEFORE UPDATE OR DELETE ON "audit_log_entries"/);
    expect(initSql).toMatch(/BEFORE UPDATE OR DELETE ON "decision_log_entries"/);
    expect(initSql).toMatch(/BEFORE TRUNCATE ON "audit_log_entries"/);
    expect(initSql).toMatch(/BEFORE TRUNCATE ON "decision_log_entries"/);
  });

  it('creates snake_case tables for every model', () => {
    expect(initSql).toMatch(/CREATE TABLE "operators"/);
    expect(initSql).toMatch(/CREATE TABLE "audit_log_entries"/);
    expect(initSql).toMatch(/CREATE TABLE "decision_log_entries"/);
  });
});
