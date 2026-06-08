# Deckhand E2E Test Plan (Playwright)

Cross-app, browser-driven verification that runs the **real** stack — web app +
Control Plane + (from Story 2.4) a real Per-Host Agent — against a real Postgres.
Kept out of the fast unit gate.

## Run it locally (one command)

```
pnpm --filter @deckhand/e2e browsers      # once: install Playwright Chromium
pnpm --filter @deckhand/e2e test:e2e:local
```

`test:e2e:local` runs `scripts/db-up.sh` (idempotently brings up a pgvector
Postgres in podman, **resets the schema**, applies migrations — the auth journey
does single-use first-run setup, so every run needs a clean DB) and then
`playwright test`. Playwright itself boots the Control Plane + web dev server.

- `pnpm --filter @deckhand/e2e db:up` — just (re)provision the fresh DB.
- `pnpm --filter @deckhand/e2e test:e2e` — assumes the DB is already up (CI path).
- Focus one journey: `pnpm --filter @deckhand/e2e test:e2e -- --project=terminal`.

## Harness

- **Boots** (Playwright `webServer`): the compiled Control Plane (`tsc` build —
  NestJS DI needs decorator metadata) on :3000 and the web dev server on :5173.
  `reuseExistingServer` is on locally, so a CP/web you already have running is
  reused; otherwise Playwright starts them.
- **Postgres**: `scripts/db-up.sh` runs the `deckhand-e2e-db` pgvector container
  (podman; falls back to docker) at the default `E2E_DATABASE_URL`. Override the
  URL via that env var.
- **Projects run serially** (1 worker) in dependency order. `auth` does first-run
  setup and saves an operator `storageState` reused by every other project.

## Projects (current)

| Project | Story | Proves |
|---|---|---|
| `auth` | 1.4 | passkey + TOTP first-run, gating, sign-out (saves storageState) |
| `shell` | 1.3 | authenticated shell renders |
| `api` | 1.5 | scoped-token issue/use, dual-guard, RFC 9457 |
| `registry` | 1.6 | host register, project bind, refuse unknown host, scope-gate |
| `agent-setup` | 2.1 | **boots a real agent**: register host+project, mint `agents:connect` token, dial in → host reachable |
| `terminal` | 2.2/2.3/2.4 | spawn under PTY → attach terminal → echo round-trip → reattach + "reattached, live" → list → terminate |
| `agent-teardown` | — | kills the agent process group + cleans the workspace |

## Stage 0 — Agent-in-the-loop (the load-bearing piece) ✅

`agent-setup` registers a host + project, mints a token, and boots the real
`apps/agent` as a **detached** child pointed at the e2e Control Plane, with
`AGENT_CODING_AGENT_CMD` = `fixtures/fake-agent.mjs` — a deterministic PTY program
(banner + line echo + `exit`), NOT `claude`, so terminal output is assertable.
State (host/project ids, agent pid, workspace) is stashed in `.auth/agent.json`;
`agent-teardown` (a project `teardown`) `SIGTERM`s the process group afterwards.

This is the prerequisite for ALL Epic 2 e2e — sessions/terminal need a live agent.

## Stage 1 — Session lifecycle (2.2/2.3) ✅ (folded into `terminal`)

Spawn `POST /sessions` → `running`; listed by `GET /sessions`; `DELETE` → 204 →
`terminated`. (Reconcile-to-`exited` on agent death is a natural Stage-1b add: kill
the agent mid-session and assert the next list shows `exited`.)

## Stage 2 — Interactive terminal (2.4) ✅

With a session running under the fake PTY: open `/sessions/$id`, assert the inset
`role="application"` pane + the banner renders (agent dial-back + relay + PTY
output); type `ping`⏎ and assert `echo: ping` (bidirectional stream); `reload()`
to reattach and assert the banner replays + the `aria-live` region reads
"reattached, live".

## Backlog (next slices)

- **Reconcile-to-exited:** kill the agent during a session; assert `exited` + the
  live `session.status.changed` pill update in the Sessions pane.
- **Reachability lifecycle:** agent disconnect → host flips `unreachable` (2.1).
- **Spawn refusals:** per-project cap, unattended-needs-envelope, host unreachable.
- **Auth on the terminal WS:** a scoped token without `sessions:attach` is rejected;
  a foreign session id is 404 (no leak).
- **CI:** add a Postgres service + `pnpm exec playwright install --with-deps` and
  run the e2e job on PRs (still separate from the unit gate).
- **Accessibility:** axe pass over the terminal surface (jsdom can't do contrast).

## Conventions

- Reuse the operator `storageState`; use `request` for API journeys, `page` for UI.
- Deterministic fakes over real tools (fake-agent, not `claude`) for stable asserts.
- Serial + 1 worker (shared single-operator DB state); fresh DB per full run.
