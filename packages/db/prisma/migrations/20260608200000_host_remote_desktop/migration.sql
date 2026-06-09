-- Remote desktop / console access (Story 2.6, FR-8 / AR-12). Adds the host's
-- remote-desktop capability column, mirrored from the Per-Host Agent's
-- reportHealth declaration. NULL = not configured (terminal-only fallback);
-- 'vnc' | 'rdp' when the host advertises it. Additive + nullable — no backfill.

-- AlterTable
ALTER TABLE "hosts" ADD COLUMN "remote_desktop_type" TEXT;
