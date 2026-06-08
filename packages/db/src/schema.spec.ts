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
    // Both now exist (Story 2.2 added the coding Session): the auth session is
    // OperatorSession/operator_sessions; the coding session is Session/sessions.
    // The OperatorSession block must map to operator_sessions, never sessions.
    const authBlock = schema.match(/model OperatorSession\s*{[\s\S]*?@@map\("operator_sessions"\)\s*}/)?.[0] ?? '';
    expect(authBlock).toMatch(/@@map\("operator_sessions"\)/);
    expect(authBlock).not.toMatch(/@@map\("sessions"\)/);
  });

  it('declares the coding Session entity, distinct from operator_sessions (Story 2.2)', () => {
    expect(schema).toMatch(/model Session\s*{/);
    const sessionBlock = schema.match(/model Session\s*{[\s\S]*?@@map\("sessions"\)\s*}/)?.[0] ?? '';
    expect(sessionBlock).toMatch(/@@map\("sessions"\)/);
    // It carries host/project/mode/status — the Epic-2 spawn entity, not auth.
    expect(sessionBlock).toMatch(/host_id/);
    expect(sessionBlock).toMatch(/project_id/);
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

  // --- Story 1.6 host & multi-project registry (FR-3) --------------------
  it('declares the host registry keyed to an operator, name-unique per operator', () => {
    expect(schema).toMatch(/model Host\s*{/);
    expect(schema).toMatch(/@@map\("hosts"\)/);
    expect(schema).toMatch(/operatorId\s+String\s+@map\("operator_id"\)/);
    expect(schema).toMatch(/reachability\s+String\s+@default\("unknown"\)/);
    expect(schema).toMatch(/agentId\s+String\?\s*@map\("agent_id"\)/);
    expect(schema).toMatch(/lastSeenAt\s+DateTime\?\s*@map\("last_seen_at"\)/);
    const hostBlock = schema.match(/model Host\s*{[\s\S]*?@@map\("hosts"\)\s*}/)?.[0] ?? '';
    expect(hostBlock).toMatch(/@@unique\(\[operatorId, name\]\)/);
  });

  it('declares the project registry bound to a repo + framework, name-unique per operator', () => {
    expect(schema).toMatch(/model Project\s*{/);
    expect(schema).toMatch(/@@map\("projects"\)/);
    expect(schema).toMatch(/repoUrl\s+String\s+@map\("repo_url"\)/);
    expect(schema).toMatch(/framework\s+String/);
    const projectBlock = schema.match(/model Project\s*{[\s\S]*?@@map\("projects"\)\s*}/)?.[0] ?? '';
    expect(projectBlock).toMatch(/@@unique\(\[operatorId, name\]\)/);
  });

  it('declares the project↔host join (cascade from project, restrict from host)', () => {
    expect(schema).toMatch(/model ProjectHost\s*{/);
    expect(schema).toMatch(/@@map\("project_hosts"\)/);
    const joinBlock = schema.match(/model ProjectHost\s*{[\s\S]*?@@map\("project_hosts"\)\s*}/)?.[0] ?? '';
    expect(joinBlock).toMatch(/@@unique\(\[projectId, hostId\]\)/);
    expect(joinBlock).toMatch(/references:\s*\[id\],\s*onDelete:\s*Cascade/);
    expect(joinBlock).toMatch(/references:\s*\[id\],\s*onDelete:\s*Restrict/);
  });

  it('keeps the registry tables distinct from the coding Session entity (ses_)', () => {
    // hosts/projects (FR-3) are not the coding Session domain — their own blocks
    // map to hosts/projects, while the Session entity (Story 2.2) references them.
    const hostBlock = schema.match(/model Host\s*{[\s\S]*?@@map\("hosts"\)\s*}/)?.[0] ?? '';
    const projectBlock = schema.match(/model Project\s*{[\s\S]*?@@map\("projects"\)\s*}/)?.[0] ?? '';
    expect(hostBlock).not.toMatch(/@@map\("sessions"\)/);
    expect(projectBlock).not.toMatch(/@@map\("sessions"\)/);
  });

  // --- Story 2.5 co-pilot hook-gate approvals (FR-13 / AR-17) -------------
  it('adds the blocked_reason column the hook-gate finally drives', () => {
    const sessionBlock = schema.match(/model Session\s*{[\s\S]*?@@map\("sessions"\)\s*}/)?.[0] ?? '';
    expect(sessionBlock).toMatch(/blockedReason\s+String\?\s*@map\("blocked_reason"\)/);
  });

  it('declares the mutable session_approvals working table (not append-only)', () => {
    expect(schema).toMatch(/model SessionApproval\s*{/);
    const block = schema.match(/model SessionApproval\s*{[\s\S]*?@@map\("session_approvals"\)\s*}/)?.[0] ?? '';
    expect(block).toMatch(/@@map\("session_approvals"\)/);
    expect(block).toMatch(/ruleSignature\s+String\s+@map\("rule_signature"\)/);
    expect(block).toMatch(/status\s+String\s+@default\("pending"\)/);
    // Mutable (one transition) → carries an updatedAt, unlike the audit tables.
    expect(block).toMatch(/@updatedAt/);
    // Cascades when its session is deleted, and on its operator (referential
    // integrity on operator_id — matches every other operator-owning table).
    expect(block).toMatch(/session\s+Session\s+@relation[\s\S]*onDelete:\s*Cascade/);
    expect(block).toMatch(/operator\s+Operator\s+@relation[\s\S]*onDelete:\s*Cascade/);
  });

  it('declares the always_allow_rules table deduped by its match key', () => {
    expect(schema).toMatch(/model AllowRule\s*{/);
    const block = schema.match(/model AllowRule\s*{[\s\S]*?@@map\("always_allow_rules"\)\s*}/)?.[0] ?? '';
    expect(block).toMatch(/@@unique\(\[operatorId, projectId, toolName, ruleSignature\]/);
    expect(block).toMatch(/project\s+Project\s+@relation[\s\S]*onDelete:\s*Cascade/);
    expect(block).toMatch(/operator\s+Operator\s+@relation[\s\S]*onDelete:\s*Cascade/);
  });
});
