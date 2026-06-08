-- Session lifecycle completion (Story 2.3, FR-6). Adds the `ended_at` terminal
-- timestamp, set when a session reaches `terminated` (operator terminate),
-- `exited` (process ended on its own — reconciled), or `failed`. The `status`
-- vocabulary expansion (`blocked`/`terminated`/`exited`) needs NO column change:
-- `status` is a plain TEXT column and the Zod enum in @deckhand/contracts is the
-- single source of truth.
--
-- No new grant block is needed — `deckhand_app` already holds
-- SELECT/INSERT/UPDATE/DELETE on "sessions" (granted in 20260607080000_sessions),
-- and ALTER TABLE ... ADD COLUMN does not alter table-level DML grants.

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN "ended_at" TIMESTAMP(3);
