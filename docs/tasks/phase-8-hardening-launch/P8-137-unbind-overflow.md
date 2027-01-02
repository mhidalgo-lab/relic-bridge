---
id: P8-137
title: Admin panel - wrap long email addresses on narrow screens
phase: 8
status: review
priority: low
depends_on: [P8-136]
adr: []
owner: claude-agent
---

# P8-137 — Admin panel: wrap long email addresses on narrow screens

## Goal
The "Move to another provider" page is 11 px too wide at 320 px when the system font is a wide one (DejaVu Sans, as on the
GitHub runners), so the weekly `Admin browser E2E` run fails there but passes on machines with a narrower font.

## Scope
- `packages/admin-ui/assets/admin.css`: words that do not fit wrap anywhere inside `main`.

## Acceptance criteria
- [x] `pnpm test:e2e` passes with a narrow and with a wide system font.

## Security notes
None: style only.

## Docs to update
- None.
