# Installing the Per-Host Agent

The **Per-Host Agent** is a lightweight process you install on each Dev VM you
want Deckhand to drive. It **dials out** to the Control Plane over an
authenticated [MCP](https://modelcontextprotocol.io) channel and registers
itself — the VM **never opens an inbound port**, and the Control Plane can only
ever act on the VM through a fixed set of **typed tools** (it cannot run
arbitrary commands). This is the trust edge (FR-4 / NFR-1 / AR-7).

This guide takes you from a registered host to a **reachable** Agent in a few
minutes. It assumes you already have a running Control Plane (see
[`self-hosting.md`](self-hosting.md)).

## Prerequisites

- A Linux Dev VM you control, with **outbound** network access to the Control
  Plane (no inbound ports needed).
- **Node.js 24+** and **git** on the VM. (`pnpm` is installed for you if absent.)
  - Or, for a container install, **Docker**/**Podman** — see [Container
    install](#container-install).
- A checkout of the Deckhand repo on the VM (the Agent builds against the shared
  `@deckhand/contracts` package, and only that).

## 1. Register the host and mint a token

In the Control Plane web app:

1. **Settings → Registry → Hosts → Add host.** Give it a name and address. Copy
   the generated **`host_…` id** — this is `DECKHAND_HOST_ID`.
2. **Settings → Registry → Tokens → Issue token.** Scope it to **`agents:connect`**
   (and nothing else — the Agent needs no REST authority). Copy the one-time
   **`dk_…` secret** — this is `DECKHAND_AGENT_TOKEN`. It is shown **once**.

You also need the Control Plane's Agent WebSocket URL — its public origin plus
`/api/v1/agents/connect`, e.g.
`wss://deck.example.com/api/v1/agents/connect` — this is `CONTROL_PLANE_WS_URL`.

> The token is the Agent's only credential. Treat it like a password: it is never
> logged by the Agent or the Control Plane, and it is sent only in the connection
> `Authorization` header (never a URL query string).

## 2. Run the installer

From the repo checkout on the Dev VM:

```bash
CONTROL_PLANE_WS_URL=wss://deck.example.com/api/v1/agents/connect \
DECKHAND_AGENT_TOKEN=dk_your-scoped-token \
DECKHAND_HOST_ID=host_your-host-id \
apps/agent/install.sh
```

The installer (`apps/agent/install.sh`):

1. validates the three values (without echoing the secret);
2. ensures Node 24+ and pnpm (via `npm`, **not** Corepack — matching the rest of
   the toolchain);
3. builds `@deckhand/agent` and **only** its dependency `@deckhand/contracts`;
4. writes `apps/agent/.env` (mode `0600`, it holds the token);
5. prints the command to start the Agent.

To install and start a **systemd** service instead, append `--systemd`:

```bash
… apps/agent/install.sh --systemd
# starts deckhand-agent.service; tail with: journalctl -u deckhand-agent -f
```

Otherwise start it in the foreground with the command the installer prints:

```bash
set -a && . apps/agent/.env && set +a && node apps/agent/dist/main.js
```

## 3. Confirm the host is reachable

Back in **Settings → Registry → Hosts**, the host's reachability pill flips from
**unknown** to **reachable** within a second or two of the Agent connecting — the
page updates live (no refresh). If you stop the Agent, it flips to
**unreachable**. Under the hood the Control Plane polls the Agent's `reportHealth`
tool to keep `last seen` fresh, and the Agent reconnects automatically (jittered
backoff) if the channel drops.

If it stays **unknown**, see [Troubleshooting](#troubleshooting).

## Container install

Build and run the Agent as a container (mirrors the Control Plane image: Node 24,
non-root, no inbound port). From the repo root on the VM:

```bash
docker build -f apps/agent/Dockerfile -t deckhand-agent .
docker run --rm \
  -e CONTROL_PLANE_WS_URL=wss://deck.example.com/api/v1/agents/connect \
  -e DECKHAND_AGENT_TOKEN=dk_your-scoped-token \
  -e DECKHAND_HOST_ID=host_your-host-id \
  deckhand-agent
```

`podman build` / `podman run` work identically.

## Configuration reference

| Variable | Required | Purpose |
| --- | --- | --- |
| `CONTROL_PLANE_WS_URL` | yes | Control Plane Agent endpoint, `ws(s)://…/api/v1/agents/connect`. Outbound only. |
| `DECKHAND_AGENT_TOKEN` | yes | Opaque `dk_…` token scoped to `agents:connect`. Secret. |
| `DECKHAND_HOST_ID` | yes | The `host_…` id of this VM from the registry. |
| `AGENT_LOG_LEVEL` | no | `debug` \| `info` \| `warn` \| `error` (default `info`). |

A missing or malformed value fails fast at startup with a message naming the
offending variable (the secret value is never printed).

## Troubleshooting

- **Host stays `unknown`.** The Agent never connected. Check the VM has outbound
  reachability to `CONTROL_PLANE_WS_URL` and that the Agent process is running
  (`journalctl -u deckhand-agent -f` for the systemd install). The Agent logs a
  structured line per connection attempt.
- **Connection rejected / closes immediately (4401/4403).** The token is invalid,
  revoked, or missing the `agents:connect` scope. Re-issue a correctly-scoped
  token. Every rejection is recorded in the Control Plane's audit log.
- **Rejected with a host mismatch (4404).** `DECKHAND_HOST_ID` is unknown or not
  owned by the token's operator. Confirm the `host_…` id from Settings → Registry.
- **`CONTROL_PLANE_WS_URL must be a ws:// or wss:// URL`.** Use the WebSocket
  scheme (`wss://` in production), not `https://`.

## What the Agent can and cannot do

The Agent exposes exactly the typed MCP tools defined in `@deckhand/contracts`:
`reportHealth` (live in this release) plus `spawnSession`, `runGate`, and
`openTerminalStream` (registered but inert until later stories). There is **no**
arbitrary-command path: the Control Plane interacts with the VM solely by calling
these named tools, and the Agent shares no Control-Plane internals — only the
contracts package. This boundary is enforced in code and in CI.
