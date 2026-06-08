-- Host & multi-project registry (Story 1.6, FR-3). The operator registers Dev
-- VMs (hosts) and binds projects to a repo, a declared Framework, and one or
-- more hosts via the project_hosts join. Every session/gate/git/board action
-- (Epics 2-4) resolves to a registered host + project, or is refused. All three
-- tables are MUTABLE + deletable (the operator can edit/deregister).

-- CreateTable
CREATE TABLE "hosts" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "reachability" TEXT NOT NULL DEFAULT 'unknown',
    "agent_id" TEXT,
    "last_seen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hosts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "operator_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "repo_url" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_hosts" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "host_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_hosts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "hosts_operator_id_name_key" ON "hosts"("operator_id", "name");

-- CreateIndex
CREATE INDEX "idx_hosts_operator_id" ON "hosts"("operator_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_operator_id_name_key" ON "projects"("operator_id", "name");

-- CreateIndex
CREATE INDEX "idx_projects_operator_id" ON "projects"("operator_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_hosts_project_id_host_id_key" ON "project_hosts"("project_id", "host_id");

-- CreateIndex
CREATE INDEX "idx_project_hosts_host_id" ON "project_hosts"("host_id");

-- AddForeignKey
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_hosts" ADD CONSTRAINT "project_hosts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_hosts" ADD CONSTRAINT "project_hosts_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Runtime role grants (Story 1.2 least-privilege posture). The
-- `20260606210000_runtime_app_role` migration's ALTER DEFAULT PRIVILEGES already
-- auto-grants DML on owner-created mutable tables to `deckhand_app`; this
-- explicit grant is belt-and-suspenders so the running Control Plane can register
-- (INSERT), list/resolve (SELECT), edit (UPDATE), and deregister/unbind (DELETE)
-- hosts, projects, and their bindings. No TRUNCATE/TRIGGER rights are granted.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "hosts" TO deckhand_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "projects" TO deckhand_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "project_hosts" TO deckhand_app;
  END IF;
END
$$;
