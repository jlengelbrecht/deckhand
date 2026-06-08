-- Scoped, revocable API tokens (Story 1.5, FR-9/FR-10 / AR-6). Opaque bearer
-- tokens for non-browser clients: only the SHA-256 hash is stored; `scopes` is
-- the explicit authorization set; `revoked_at` flips a token off immediately on
-- its next request without affecting any other token. MUTABLE (not append-only)
-- and FK to operators.

-- CreateTable
CREATE TABLE "api_tokens" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_tokens_token_hash_key" ON "api_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "idx_api_tokens_operator_id" ON "api_tokens"("operator_id");

-- AddForeignKey
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime role grants (Story 1.2 least-privilege posture). The
-- `20260606210000_runtime_app_role` migration's ALTER DEFAULT PRIVILEGES already
-- auto-grants DML on owner-created mutable tables to `deckhand_app`; this
-- explicit grant is belt-and-suspenders so the running Control Plane can issue
-- (INSERT), validate (SELECT + UPDATE last_used_at), and revoke (UPDATE
-- revoked_at) tokens. No DELETE/TRUNCATE/TRIGGER rights are granted.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "api_tokens" TO deckhand_app;
  END IF;
END
$$;
