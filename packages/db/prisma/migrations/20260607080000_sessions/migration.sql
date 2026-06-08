-- Coding-Agent sessions (Story 2.2, FR-5). The operator spawns a session on a
-- registered, reachable host bound to a project. The Control Plane is the source
-- of truth: it mints the `ses_` id, persists the row (status `spawning`), enforces
-- the per-project concurrency cap + the unattended-needs-Safety-Envelope + the
-- reachability gates, then commands the Agent (typed `spawnSession` MCP tool) to
-- start the process and flips the row to `running` (recording `agent_pid` +
-- `started_at`), or `failed`. MUTABLE. Distinct from `operator_sessions` (auth).

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "host_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'spawning',
    "agent_pid" INTEGER,
    "started_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_sessions_operator_id" ON "sessions"("operator_id");

-- CreateIndex
CREATE INDEX "idx_sessions_project_id" ON "sessions"("project_id");

-- CreateIndex
CREATE INDEX "idx_sessions_host_id" ON "sessions"("host_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime role grants (Story 1.2 least-privilege posture). The
-- `20260606210000_runtime_app_role` migration's ALTER DEFAULT PRIVILEGES already
-- auto-grants DML on owner-created mutable tables to `deckhand_app`; this explicit
-- grant is belt-and-suspenders so the running Control Plane can spawn (INSERT),
-- list/resolve (SELECT), and update status/pid (UPDATE) sessions, and terminate
-- (DELETE — Story 2.3). No TRUNCATE/TRIGGER rights are granted.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sessions" TO deckhand_app;
  END IF;
END
$$;
