# syntax=docker/dockerfile:1
#
# Per-Host Agent image (Story 2.1, AC1). Optional container install — mirrors the
# Control Plane image (Node 24 LTS, non-root, pnpm-via-npm, NO Corepack). The
# build context is the monorepo ROOT because the Agent depends on the workspace
# package @deckhand/contracts (and ONLY that — the trust edge).
#
# Run it with the three required env vars (see apps/agent/.env.example):
#   docker run --rm \
#     -e CONTROL_PLANE_WS_URL=wss://deck.example/api/v1/agents/connect \
#     -e DECKHAND_AGENT_TOKEN=dk_… -e DECKHAND_HOST_ID=host_… \
#     deckhand-agent
# The Agent dials OUT to the Control Plane; it exposes no port.

# --- build: install workspace deps and compile the Agent + contracts ---------
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.5.2
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
# `@deckhand/agent...` builds the Agent AND only its workspace deps (contracts).
RUN pnpm --filter @deckhand/agent... build

# --- runtime: Node 24, non-root, runs the compiled Agent ---------------------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
# No EXPOSE — the Agent makes only outbound connections (AR-7, AC2).
CMD ["node", "apps/agent/dist/main.js"]
