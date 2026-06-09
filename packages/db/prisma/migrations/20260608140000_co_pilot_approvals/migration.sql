-- Co-pilot hook gating (Story 2.5, FR-13 / AR-17). Adds the two mutable working
-- tables behind the inline approve/deny flow plus the session `blocked_reason`
-- column the gate finally drives. The immutable record of every approval decision
-- lives in the append-only `audit_log_entries` (NFR-4) — these tables are NOT
-- append-only, so they get NO insert-only trigger.

-- AlterTable: the inline prompt shown while a session is blocked on a gate.
ALTER TABLE "sessions" ADD COLUMN "blocked_reason" TEXT;

-- CreateTable: a pending/resolved hook-gate approval (MUTABLE, one transition).
CREATE TABLE "session_approvals" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "tool_summary" TEXT NOT NULL,
    "rule_signature" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "scope" TEXT,
    "reason" TEXT,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "session_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_session_approvals_session_id" ON "session_approvals"("session_id");

-- CreateIndex
CREATE INDEX "idx_session_approvals_session_id_status" ON "session_approvals"("session_id", "status");

-- CreateIndex: backs the operator FK / its cascade on operator delete.
CREATE INDEX "idx_session_approvals_operator_id" ON "session_approvals"("operator_id");

-- CreateTable: an always-allow rule (MUTABLE/deletable), deduped by its match key.
CREATE TABLE "always_allow_rules" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "rule_signature" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "always_allow_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_always_allow_rules_key" ON "always_allow_rules"("operator_id", "project_id", "tool_name", "rule_signature");

-- CreateIndex
CREATE INDEX "idx_always_allow_rules_operator_project" ON "always_allow_rules"("operator_id", "project_id");

-- AddForeignKey: an approval cascades when its session is deleted.
ALTER TABLE "session_approvals" ADD CONSTRAINT "session_approvals_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: an approval also cascades when its operator is deleted (referential
-- integrity on operator_id, matching every other operator-owning table).
ALTER TABLE "session_approvals" ADD CONSTRAINT "session_approvals_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: an allow rule cascades when its project is deleted.
ALTER TABLE "always_allow_rules" ADD CONSTRAINT "always_allow_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: an allow rule also cascades when its operator is deleted (the
-- operator_id leads the dedupe unique key — guard it against orphaning).
ALTER TABLE "always_allow_rules" ADD CONSTRAINT "always_allow_rules_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime role grants (Story 1.2 least-privilege posture). The
-- `20260606210000_runtime_app_role` ALTER DEFAULT PRIVILEGES already auto-grants
-- DML on owner-created mutable tables to `deckhand_app`; these explicit grants
-- are belt-and-suspenders so the running Control Plane can create + resolve
-- approvals (INSERT/SELECT/UPDATE) and create/evaluate/revoke allow rules
-- (INSERT/SELECT/DELETE). No TRUNCATE/TRIGGER rights are granted. The
-- `sessions.blocked_reason` column adds no new grant (ALTER ... ADD COLUMN does
-- not change table-level DML grants).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    -- session_approvals: INSERT/SELECT/UPDATE only — the runtime never DELETEs an
    -- approval (resolution is an UPDATE; cleanup is via the session/operator cascade,
    -- which the engine performs regardless of this role's table grants).
    GRANT SELECT, INSERT, UPDATE ON "session_approvals" TO deckhand_app;
    -- always_allow_rules: DELETE is intentional — a future story exposes a revoke UI.
    GRANT SELECT, INSERT, UPDATE, DELETE ON "always_allow_rules" TO deckhand_app;
  END IF;
END
$$;
