import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DB-free contract test over schema.prisma (AR-2). Validates the schema posture
// without needing a live database. Live migrate/generate is exercised against a
// Postgres 16 + pgvector container (Task 5) and in CI (Postgres service).
const schema = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'schema.prisma'),
  'utf8',
);

describe('Prisma schema contract', () => {
  it('uses the Prisma 7 prisma-client generator with an explicit output', () => {
    expect(schema).toMatch(/generator client\s*{[^}]*provider\s*=\s*"prisma-client"/s);
    expect(schema).toMatch(/output\s*=\s*"\.\.\/src\/generated"/);
  });

  it('targets PostgreSQL', () => {
    expect(schema).toMatch(/datasource db\s*{[^}]*provider\s*=\s*"postgresql"/s);
  });

  it('models the operator as a row (multi-user-ready)', () => {
    expect(schema).toMatch(/model Operator\s*{/);
    expect(schema).toMatch(/@@map\("operators"\)/);
  });

  it('declares append-only audit + decision tables', () => {
    expect(schema).toMatch(/model AuditLogEntry\s*{/);
    expect(schema).toMatch(/@@map\("audit_log_entries"\)/);
    expect(schema).toMatch(/model DecisionLogEntry\s*{/);
    expect(schema).toMatch(/@@map\("decision_log_entries"\)/);
  });

  it('maps camelCase fields to snake_case columns', () => {
    expect(schema).toMatch(/createdAt\s+DateTime[^\n]*@map\("created_at"\)/);
    expect(schema).toMatch(/sessionId\s+String\?\s*@map\("session_id"\)/);
  });

  it('uses string (prefixed-ULID) primary keys, never autoincrement', () => {
    expect(schema).toMatch(/id\s+String\s+@id/);
    expect(schema).not.toMatch(/@default\(autoincrement\(\)\)/);
  });

  it('keeps append-only tables free of an updatedAt (insert-only posture)', () => {
    const auditBlock = schema.match(/model AuditLogEntry\s*{[^}]*}/s)?.[0] ?? '';
    const decisionBlock = schema.match(/model DecisionLogEntry\s*{[^}]*}/s)?.[0] ?? '';
    expect(auditBlock).not.toMatch(/@updatedAt/);
    expect(decisionBlock).not.toMatch(/@updatedAt/);
  });

  // --- Story 1.4 auth models (AR-5) ---------------------------------------
  it('declares the WebAuthn credential table keyed to an operator', () => {
    expect(schema).toMatch(/model WebAuthnCredential\s*{/);
    expect(schema).toMatch(/@@map\("webauthn_credentials"\)/);
    expect(schema).toMatch(/credentialId\s+String\s+@unique\s+@map\("credential_id"\)/);
    expect(schema).toMatch(/operatorId\s+String\s+@map\("operator_id"\)/);
  });

  it('declares an encrypted-at-rest TOTP credential, one per operator', () => {
    expect(schema).toMatch(/model TotpCredential\s*{/);
    expect(schema).toMatch(/@@map\("totp_credentials"\)/);
    expect(schema).toMatch(/secretEncrypted\s+String\s+@map\("secret_encrypted"\)/);
    expect(schema).toMatch(/operatorId\s+String\s+@unique\s+@map\("operator_id"\)/);
  });

  it('declares the server-side session table (opaque token hashed at rest)', () => {
    expect(schema).toMatch(/model OperatorSession\s*{/);
    expect(schema).toMatch(/@@map\("operator_sessions"\)/);
    expect(schema).toMatch(/tokenHash\s+String\s+@unique\s+@map\("token_hash"\)/);
    expect(schema).toMatch(/expiresAt\s+DateTime\s+@map\("expires_at"\)/);
    expect(schema).toMatch(/revokedAt\s+DateTime\?\s*@map\("revoked_at"\)/);
  });

  it('keeps the auth session distinct from the coding Session entity (ses_)', () => {
    // The auth session is OperatorSession/operator_sessions — never the bare
    // Session/sessions name reserved for the Epic-2 coding-session domain.
    expect(schema).not.toMatch(/model Session\s*{/);
    expect(schema).not.toMatch(/@@map\("sessions"\)/);
  });

  it('declares the short-lived WebAuthn challenge table', () => {
    expect(schema).toMatch(/model AuthChallenge\s*{/);
    expect(schema).toMatch(/@@map\("auth_challenges"\)/);
    expect(schema).toMatch(/enum AuthChallengeKind\s*{/);
  });

  // --- Story 1.5 scoped-token model (FR-9/FR-10, AR-6) --------------------
  it('declares the scoped API-token table (opaque hash + explicit scopes + revocation)', () => {
    expect(schema).toMatch(/model ApiToken\s*{/);
    expect(schema).toMatch(/@@map\("api_tokens"\)/);
    expect(schema).toMatch(/tokenHash\s+String\s+@unique\s+@map\("token_hash"\)/);
    expect(schema).toMatch(/scopes\s+String\[\]/);
    expect(schema).toMatch(/revokedAt\s+DateTime\?\s*@map\("revoked_at"\)/);
    expect(schema).toMatch(/lastUsedAt\s+DateTime\?\s*@map\("last_used_at"\)/);
    expect(schema).toMatch(/operatorId\s+String\s+@map\("operator_id"\)/);
  });

  it('keeps the API token distinct from the auth session and coding Session', () => {
    // api_tokens (bearer, FR-10) ≠ operator_sessions (browser cookie, 1.4) ≠
    // the future coding Session (ses_). Three separate concepts.
    const tokenBlock = schema.match(/model ApiToken\s*{[\s\S]*?@@map\("api_tokens"\)\s*}/)?.[0] ?? '';
    expect(tokenBlock).toMatch(/scopes/);
    expect(tokenBlock).not.toMatch(/@@map\("operator_sessions"\)/);
  });
});
