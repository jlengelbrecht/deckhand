#!/usr/bin/env bash
# Bring up a FRESH Postgres for the e2e run (Story 2.4 harness). Idempotent:
# reuses the container if it already exists, always resets the schema (the auth
# journey does single-use first-run setup, so every run needs a clean DB).
#
# Uses podman (Docker socket is denied on the dev box). Honors E2E_DATABASE_URL
# but assumes the default creds/port unless overridden.
set -euo pipefail

CONTAINER=deckhand-e2e-db
IMAGE=docker.io/pgvector/pgvector:pg16
PG_USER=deckhand
PG_PASS=deckhand
PG_DB=deckhand
PG_PORT=5432
DATABASE_URL="${E2E_DATABASE_URL:-postgresql://${PG_USER}:${PG_PASS}@localhost:${PG_PORT}/${PG_DB}?schema=public}"

# Resolve the repo root so this works from any cwd.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

runtime=podman
command -v podman >/dev/null 2>&1 || runtime=docker
command -v "$runtime" >/dev/null 2>&1 || {
  echo "✗ neither podman nor docker found — install one to run the e2e DB" >&2
  exit 1
}

echo "→ ensuring Postgres container '${CONTAINER}' (${runtime})"
if "$runtime" ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  echo "  already running"
elif "$runtime" ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  echo "  starting existing container"
  "$runtime" start "$CONTAINER" >/dev/null
else
  echo "  creating container"
  "$runtime" run -d --name "$CONTAINER" -p "${PG_PORT}:5432" \
    -e POSTGRES_USER="$PG_USER" -e POSTGRES_PASSWORD="$PG_PASS" -e POSTGRES_DB="$PG_DB" \
    "$IMAGE" >/dev/null
fi

echo "→ waiting for Postgres to accept connections"
for _ in $(seq 1 60); do
  if "$runtime" exec "$CONTAINER" pg_isready -U "$PG_USER" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[ "${ready:-}" = 1 ] || { echo "✗ Postgres did not become ready in 60s" >&2; exit 1; }

echo "→ resetting schema (fresh DB for single-use first-run auth)"
"$runtime" exec "$CONTAINER" psql -U "$PG_USER" -d "$PG_DB" \
  -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' >/dev/null

echo "→ deploying migrations"
DATABASE_URL="$DATABASE_URL" pnpm --dir "$ROOT" --filter @deckhand/db db:deploy >/dev/null

echo "✓ Postgres ready + migrated at ${DATABASE_URL%%\?*}"
