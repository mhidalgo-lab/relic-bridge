---
id: P8-127
title: README badges for the M8ven and mcprush directory listings
phase: 8
status: review
priority: low
depends_on: []
adr: []
owner: "claude"
---

# P8-127 — README badges for the M8ven and mcprush directory listings

## Goal
relic-bridge is listed on [M8ven](https://m8ven.ai/mcp/mhidalgo-lab/relic-bridge) and
[mcprush](https://mcprush.com/to/relic-bridge-mcp). Their score badges in the README's badge row show the listings
next to the npm, CI and OpenSSF badges and link readers to them.

## Scope
- The M8ven score badge and the small mcprush score badge, appended to the README's badge row with the link targets the
  directories provide.
- Not the mcprush card (380×200): it would break the 20 px badge row.

## Acceptance criteria
- [x] Both badges are in the README badge row, after License, and link to the listing pages.
- [x] Both badge images load (`image/svg+xml`, 20 px high) on 2026-12-10.
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.

## Security notes
None for the server. The images are third-party; GitHub serves README images through its camo proxy, so the directories
do not see readers' addresses. No key, token or user data is involved.

## Docs to update
- `README.md`.

## Out of scope
- The mcprush card, and any other directory listings or submissions.
