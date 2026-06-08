-- pgvector extension — declared but DORMANT until v2 RAG (AR-2). No vector
-- columns exist in v1; this makes the extension available for later use and
-- keeps the migration reproducible on a pgvector-capable Postgres 16.
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateTable
CREATE TABLE "operators" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log_entries" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "decision_log_entries" (
    "id" TEXT NOT NULL,
    "session_id" TEXT,
    "summary" TEXT NOT NULL,
    "grounding" JSONB,
    "outcome" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "decision_log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "operators_email_key" ON "operators"("email");

-- Append-only enforcement (FR-45 / NFR-4 auditability): the audit and decision
-- logs have NO update/delete/truncate path at the DB layer for any NON-OWNER
-- role. NOTE: the table owner (the migration role) can still DISABLE/DROP these
-- triggers — a least-privilege runtime role (INSERT/SELECT only) is added in a
-- later story so the running application cannot bypass this.
CREATE OR REPLACE FUNCTION deckhand_block_mutations() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON "audit_log_entries"
  FOR EACH ROW EXECUTE FUNCTION deckhand_block_mutations();

CREATE TRIGGER audit_log_entries_no_truncate
  BEFORE TRUNCATE ON "audit_log_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION deckhand_block_mutations();

CREATE TRIGGER decision_log_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON "decision_log_entries"
  FOR EACH ROW EXECUTE FUNCTION deckhand_block_mutations();

CREATE TRIGGER decision_log_entries_no_truncate
  BEFORE TRUNCATE ON "decision_log_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION deckhand_block_mutations();
