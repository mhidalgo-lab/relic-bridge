---
id: P8-135
title: Clear the failing dependency audit (ws, four advisories)
phase: 8
status: review
priority: high
depends_on: []
adr: []
owner: claude-agent
---

# P8-135 — Clear the failing dependency audit (ws, four advisories)

## Goal
The `Dependency audit` job (`pnpm audit --audit-level high`) fails on every PR: `ws` 8.23.1 has four high denial-of-service
advisories (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525), fixed in 8.23.4.

## Scope
- Override `ws` to 8.23.4. It is reached only through `miniflare` (`wrangler`, `@cloudflare/vitest-plugin`): development
  tools, in no shipped artifact (`pnpm audit --prod` is clean).

## Acceptance criteria
- [x] `pnpm audit --audit-level high` passes; only `ws` changes in the lockfile.
- [x] The Workers runtime tests pass with the override.

## Security notes
T18. 8.23.4 is older than the minimum release age, so no exclusion is needed.

## Docs to update
- `docs/RESEARCH.md` (dependency overrides).

## Out of scope
- Dropping the override: when `miniflare` pins a patched `ws`.
