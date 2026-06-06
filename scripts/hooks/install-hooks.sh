#!/bin/bash
# Installs Deckhand's git hooks into .git/hooks.
# Run from anywhere inside the repo:  scripts/hooks/install-hooks.sh
#
# Once the monorepo is scaffolded (Story 1.1), this can be wired to run
# automatically via a package.json "prepare" script / husky.
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
HOOK_SRC="$REPO_ROOT/scripts/hooks"
HOOK_DST="$REPO_ROOT/.git/hooks"

mkdir -p "$HOOK_DST"
for hook in commit-msg; do
  cp "$HOOK_SRC/$hook" "$HOOK_DST/$hook"
  chmod +x "$HOOK_DST/$hook"
  echo "installed: .git/hooks/$hook"
done
echo "Deckhand git hooks installed."
