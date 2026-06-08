-- Least-privilege runtime role (Story 1.2). Migrations run as the table OWNER
-- (which can create/drop triggers); the long-running Control Plane connects as
-- `deckhand_app` instead. This role can SELECT/INSERT the append-only audit and
-- decision logs but cannot UPDATE/DELETE/TRUNCATE them, nor DISABLE/DROP their
-- triggers (it is not the owner and has no trigger-admin right) — so the
-- append-only guarantee from the init migration holds against the application
-- role itself, not just the trigger mechanism. The role's password is set at
-- deploy time via ALTER ROLE (env-driven), never hard-coded here.

-- Idempotent role creation so `migrate deploy` is safe to re-run.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    CREATE ROLE deckhand_app LOGIN;
  END IF;
END
$$;

-- Schema usage.
GRANT USAGE ON SCHEMA public TO deckhand_app;

-- Append-only logs: SELECT + INSERT only (no UPDATE/DELETE/TRUNCATE/TRIGGER).
REVOKE ALL ON "audit_log_entries" FROM deckhand_app;
REVOKE ALL ON "decision_log_entries" FROM deckhand_app;
GRANT SELECT, INSERT ON "audit_log_entries", "decision_log_entries" TO deckhand_app;

-- Mutable tables: full DML, but not owner-only rights (TRUNCATE/TRIGGER/DDL).
GRANT SELECT, INSERT, UPDATE, DELETE ON "operators" TO deckhand_app;

-- Future mutable tables created by the owner get the same DML grant
-- automatically. Append-only tables added later must REVOKE UPDATE/DELETE in
-- their own migration (the block-mutations triggers are the backstop).
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO deckhand_app;
