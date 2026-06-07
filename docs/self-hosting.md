# Self-Hosting Deckhand

This guide takes you from a clean machine to a reachable Deckhand Control Plane
in roughly 30 minutes. The shipped stack is deliberately lean: just the
**Control Plane** and **PostgreSQL 16** — no Redis, no bundled gateway, no
bundled vault. No code, credentials, or control traffic ever transit a
third-party Deckhand-operated service.

## Prerequisites

- A Linux host (or VM) you control.
- **Docker Engine** + the **Docker Compose** plugin (`docker compose version`).
  - Rootless **Podman** with `podman compose` works too — substitute `podman
    compose` for `docker compose` throughout.
- `git`.

That's all. The Control Plane and database run as containers; nothing else is
installed on the host.

## 1. Get the code

```bash
git clone <your-fork-or-mirror-url> deckhand
cd deckhand
```

## 2. Configure the environment

```bash
cp .env.example .env
```

Open `.env` and set the **required** values (the file marks each as `[required]`
or `[optional]`):

| Variable | Required | Purpose |
| --- | --- | --- |
| `POSTGRES_USER` | yes | Postgres owner role (runs migrations, owns tables) |
| `POSTGRES_PASSWORD` | yes | Owner role password |
| `POSTGRES_DB` | yes | Database name |
| `APP_DB_PASSWORD` | yes | Password for the least-privilege `deckhand_app` runtime role |
| `PORT` | no (default `3000`) | Host port for the Control Plane (published to `127.0.0.1`) |
| `DB_PORT` | no (default `5432`) | Host port for Postgres (published to `127.0.0.1`) |
| `DATABASE_URL` | only for host-side Prisma | Used by the Prisma CLI on the host; the containers build their own URLs |

Use strong passwords and avoid single quotes in their values.

## 3. Bring up the stack

```bash
docker compose up -d
```

This:

1. Starts **PostgreSQL 16 + pgvector** and waits until it is healthy.
2. Runs the one-shot **migrate** job, which (as the owner role) applies all
   database migrations, grants the least-privilege `deckhand_app` runtime role
   its privileges, and reconciles that role's password from `APP_DB_PASSWORD`.
3. Starts the **Control Plane**, which connects as `deckhand_app` and begins
   serving once the database is reachable.

Because the migrate job reconciles the runtime password on every `up`, rotating
`APP_DB_PASSWORD` in `.env` takes effect on the next `docker compose up` — no
volume recreation required.

## 4. Verify it's up

```bash
curl -fsS http://127.0.0.1:3000/health
```

A ready instance returns HTTP `200` with a body like:

```json
{ "status": "ok", "version": "0.0.0", "uptimeSeconds": 12 }
```

If the database is not reachable, `/health` returns HTTP `503` with an
RFC 9457 problem-details body — and the container reports unhealthy.

Check status and logs:

```bash
docker compose ps
docker compose logs -f control-plane
```

## 5. Reach it from outside (optional)

Deckhand binds **localhost only** — its host ports publish to `127.0.0.1`, never
`0.0.0.0`. It exposes no inbound port to your network. External access is a
transport concern, handled outside Deckhand:

- **Cloudflare Tunnel + Access** is the documented primary path (outbound-only;
  no inbound port opened). See [cloudflare-tunnel.md](./cloudflare-tunnel.md).
- **Tailscale** is supported as an alternative.

> App-level operator authentication (passkey) lands in a later story; until
> then, do **not** expose the instance to an untrusted network.

## Configuration: required vs optional

- **Required:** `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`,
  `APP_DB_PASSWORD`.
- **Optional:** `PORT`, `DB_PORT` (sensible defaults), `DATABASE_URL` (only if
  you run the Prisma CLI directly on the host).

The Control Plane **fails fast** on a missing or malformed required variable: it
prints a message naming the offending variable and exits, rather than starting
half-configured.

## Troubleshooting

- **`Invalid environment configuration: - DATABASE_URL: …`** — a required env var
  is missing or malformed. The message names each offending variable. Fix `.env`
  (or the service environment) and `docker compose up -d` again.
- **`migrate` exits non-zero** — usually the database wasn't healthy or the owner
  credentials are wrong. Check `docker compose logs migrate` and confirm
  `POSTGRES_*` values.
- **`control-plane` unhealthy** — confirm the `migrate` job completed
  successfully (`docker compose logs migrate`); it must finish before the Control
  Plane starts. A `503` from `/health` means the Control Plane is up but cannot
  reach the database — check that `db` is healthy and that `migrate` ran.

## Tear down

```bash
docker compose down        # stop containers, keep data
docker compose down -v     # stop containers AND delete the database volume
```
