---
id: P8-136
title: Browser tests - repair the OAuth run and cover the "Change key" page
phase: 8
status: review
priority: medium
depends_on: [P8-65]
adr: []
owner: claude-agent
---

# P8-136 — Browser tests: repair the OAuth run and cover the "Change key" page

## Goal
The weekly `Admin browser E2E` run has failed since at least 2026-11-23, so it could hide a real problem. The OAuth test still
looks for "Don't ask again" on the consent page of an app that registered itself; P8-65 removed that on purpose.

## Scope
- `e2e/oauth.spec.ts`: an app that registered itself is asked about every time. The remembered apps page is tested with a
  row written to the test database, because only an app with a public https metadata document can be remembered and the
  server refuses to fetch one from loopback. No test hook is added to that guard.
- `e2e/member-key.spec.ts`: the member's "Change key" page.

## Acceptance criteria
- [x] `pnpm test:e2e` passes at 1280 px and 320 px.
- [x] No change to shipped code.

## Security notes
T9, T25: the consent rule of P8-65 is now checked in a browser. T3: the "Change key" page follows the rule on project
defaults.

## Docs to update
- `docs/dev/admin-ui.md`, `docs/dev/oauth.md`.

## Out of scope
- Running the browser tests on pull requests (Actions minutes, P4-11).
