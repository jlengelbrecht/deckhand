# syntax=docker/dockerfile:1
#
# Control Plane image (Story 1.2, AC1). Multi-stage, Node 24 LTS, runs as a
# non-root user. The build context is the monorepo ROOT (see docker-compose.yml
# `build.context: .`) because the control plane depends on workspace packages
# (@deckhand/contracts, @deckhand/db, @deckhand/config).
#
# One image serves two compose services: the long-running `control-plane`
# (default CMD) and the one-shot `migrate` (overrides `command:` to run
# `prisma migrate deploy`) — so the Prisma CLI + committed migrations travel
# with the image.

# --- build: install workspace deps and compile the control plane + its deps ---
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Prisma needs OpenSSL present; ca-certificates for TLS to Postgres.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# No Corepack in this toolchain — install pnpm via npm (mirrors the dev host).
RUN npm install -g pnpm@11.5.2
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
# Turborepo builds the control plane AND its workspace deps (contracts, db,
# config), including `prisma generate` inside @deckhand/db.
RUN pnpm --filter @deckhand/control-plane... build

# --- runtime: Node 24, non-root, runs the compiled control plane ---
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.5.2
WORKDIR /app
# Built monorepo. The Prisma client is regenerated during the build stage
# (`.dockerignore` excludes the host's generated/ + dist), and the committed
# migrations travel in packages/db. The `node` user ships with the base image.
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["node", "apps/control-plane/dist/main.js"]
