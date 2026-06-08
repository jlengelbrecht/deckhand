#!/usr/bin/env bash
#
# Per-Host Agent installer (FR-4, AC1). Reproducible install on a fresh Linux Dev
# VM: ensures the toolchain, builds the Agent against ONLY @deckhand/contracts
# (no Control-Plane internals — the trust edge), writes its env, and starts it.
#
# Run from a checkout of the Deckhand repo on the Dev VM:
#   CONTROL_PLANE_WS_URL=wss://deck.example/api/v1/agents/connect \
#   DECKHAND_AGENT_TOKEN=dk_… \
#   DECKHAND_HOST_ID=host_… \
#   apps/agent/install.sh [--systemd]
#
# The three variables come from the Control Plane: register the host in Settings
# (Story 1.6) to get its host_… id, then mint a token scoped to `agents:connect`.
# See docs/agent-install.md for the full walkthrough.
set -euo pipefail

NODE_MAJOR_MIN=24
PNPM_VERSION=11.5.2

# Resolve the repo root from this script's location (apps/agent/install.sh).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
AGENT_DIR="${SCRIPT_DIR}"
ENV_FILE="${AGENT_DIR}/.env"

log()  { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
fail() { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

# --- 1. Validate required config (values are NEVER echoed) -------------------
: "${CONTROL_PLANE_WS_URL:?Set CONTROL_PLANE_WS_URL (e.g. wss://deck.example/api/v1/agents/connect)}"
: "${DECKHAND_AGENT_TOKEN:?Set DECKHAND_AGENT_TOKEN (a dk_ token scoped to agents:connect)}"
: "${DECKHAND_HOST_ID:?Set DECKHAND_HOST_ID (the host_ id from Settings → Registry)}"
case "${CONTROL_PLANE_WS_URL}" in
  ws://*|wss://*) ;;
  *) fail "CONTROL_PLANE_WS_URL must be a ws:// or wss:// URL" ;;
esac
case "${DECKHAND_AGENT_TOKEN}" in dk_*) ;; *) fail "DECKHAND_AGENT_TOKEN must be a dk_ token" ;; esac
case "${DECKHAND_HOST_ID}"     in host_*) ;; *) fail "DECKHAND_HOST_ID must be a host_ id" ;; esac

# --- 2. Ensure the toolchain (Node >=24, pnpm via npm — NO Corepack) ---------
command -v node >/dev/null 2>&1 || fail "Node.js ${NODE_MAJOR_MIN}+ is required but not installed."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "${NODE_MAJOR}" -ge "${NODE_MAJOR_MIN}" ] || fail "Node.js ${NODE_MAJOR_MIN}+ required; found $(node -v)."
if ! command -v pnpm >/dev/null 2>&1; then
  log "Installing pnpm@${PNPM_VERSION} (via npm; Corepack is not used in this toolchain)"
  npm install -g "pnpm@${PNPM_VERSION}"
fi

# --- 3. Build the Agent + ONLY its workspace dep (@deckhand/contracts) -------
log "Installing workspace dependencies"
( cd "${REPO_ROOT}" && pnpm install --frozen-lockfile )
log "Building @deckhand/agent and its dependency graph (contracts only)"
( cd "${REPO_ROOT}" && pnpm --filter @deckhand/agent... build )

# --- 4. Write the Agent env (0600 — it holds the secret token) ---------------
log "Writing ${ENV_FILE}"
umask 077
cat > "${ENV_FILE}" <<EOF
CONTROL_PLANE_WS_URL=${CONTROL_PLANE_WS_URL}
DECKHAND_AGENT_TOKEN=${DECKHAND_AGENT_TOKEN}
DECKHAND_HOST_ID=${DECKHAND_HOST_ID}
AGENT_LOG_LEVEL=${AGENT_LOG_LEVEL:-info}
EOF

# --- 5. Start (systemd unit, or print the run command) ----------------------
if [ "${1:-}" = "--systemd" ]; then
  command -v systemctl >/dev/null 2>&1 || fail "--systemd requested but systemctl is not available."
  UNIT=/etc/systemd/system/deckhand-agent.service
  log "Installing systemd unit ${UNIT} (requires sudo)"
  sudo tee "${UNIT}" >/dev/null <<EOF
[Unit]
Description=Deckhand Per-Host Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_ROOT}
EnvironmentFile=${ENV_FILE}
ExecStart=$(command -v node) ${AGENT_DIR}/dist/main.js
Restart=always
RestartSec=5
# The Agent reconnects with its own backoff; systemd restarts only on a crash.

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable --now deckhand-agent.service
  log "Agent started as deckhand-agent.service. Tail logs: journalctl -u deckhand-agent -f"
else
  log "Build complete. Start the Agent with:"
  printf '    set -a && . %s && set +a && node %s/dist/main.js\n' "${ENV_FILE}" "${AGENT_DIR}"
  log "Or re-run with --systemd to install + start a service unit."
fi
