-- Single-operator authentication (Story 1.4, FR-2 / AR-5). Adds the WebAuthn
-- credential, TOTP fallback, server-side session, and short-lived ceremony
-- challenge tables. All are MUTABLE (not append-only) and FK to operators.

-- CreateEnum
CREATE TYPE "AuthChallengeKind" AS ENUM ('registration', 'authentication');

-- CreateTable
CREATE TABLE "webauthn_credentials" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webauthn_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "totp_credentials" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "secret_encrypted" TEXT NOT NULL,
    "last_used_step" INTEGER,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "totp_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_sessions" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "operator_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_challenges" (
    "id" TEXT NOT NULL,
    "kind" "AuthChallengeKind" NOT NULL,
    "challenge" TEXT NOT NULL,
    "operator_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "webauthn_credentials_credential_id_key" ON "webauthn_credentials"("credential_id");

-- CreateIndex
CREATE INDEX "idx_webauthn_credentials_operator_id" ON "webauthn_credentials"("operator_id");

-- CreateIndex
CREATE UNIQUE INDEX "totp_credentials_operator_id_key" ON "totp_credentials"("operator_id");

-- CreateIndex
CREATE UNIQUE INDEX "operator_sessions_token_hash_key" ON "operator_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "idx_operator_sessions_operator_id" ON "operator_sessions"("operator_id");

-- CreateIndex
CREATE INDEX "idx_auth_challenges_expires_at" ON "auth_challenges"("expires_at");

-- AddForeignKey
ALTER TABLE "webauthn_credentials" ADD CONSTRAINT "webauthn_credentials_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "totp_credentials" ADD CONSTRAINT "totp_credentials_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_sessions" ADD CONSTRAINT "operator_sessions_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_challenges" ADD CONSTRAINT "auth_challenges_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime role grants (Story 1.2 least-privilege posture). The
-- `20260606210000_runtime_app_role` migration set ALTER DEFAULT PRIVILEGES so
-- owner-created mutable tables auto-grant DML to `deckhand_app`; these explicit
-- grants are belt-and-suspenders so the running Control Plane can read/write the
-- auth tables (sessions need DELETE/UPDATE; challenges need cleanup) regardless
-- of who created them. The append-only audit/decision logs are untouched.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "webauthn_credentials", "totp_credentials", "operator_sessions", "auth_challenges"
      TO deckhand_app;
  END IF;
END
$$;
