# Contributing to Deckhand

## No AI attribution

Deckhand carries **zero AI-tool attribution** in its history. Commits, code
comments, and PR descriptions must not credit Claude, Copilot, Codex, Cursor,
or any other AI tool. You own the work you submit — attribute it to yourself,
not to a tool.

This is enforced at two layers:

1. **Local `commit-msg` hook** (`scripts/hooks/commit-msg`) silently strips AI
   `Co-Authored-By` / `Generated-By` trailers and "Generated with …" footers
   from your commit messages before they land.
2. **`Attribution Check` CI** (`.github/workflows/attribution-check.yml`) scans
   every PR's commit trailers, changed-code comments, and description. It posts
   a sticky findings comment, fails on any finding, and auto-closes the PR on a
   CRITICAL violation (a non-whitelisted bot/AI co-author, which is permanent in
   PR history).

### Quick start — install the hook

Run once after cloning:

```bash
scripts/hooks/install-hooks.sh
```

(or copy it manually:)

```bash
cp scripts/hooks/commit-msg .git/hooks/commit-msg && chmod +x .git/hooks/commit-msg
```

### Bot whitelist

Legitimate project infrastructure bots (`github-actions[bot]`,
`dependabot[bot]`, `renovate[bot]`) are allowed as co-authors. To add another,
open an issue — do not add AI coding tools to this list.
