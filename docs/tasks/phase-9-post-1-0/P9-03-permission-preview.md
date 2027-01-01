---
id: P9-03
title: Preview the effect of a project or grant change
phase: 9
status: todo
priority: low
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-03 — Preview the effect of a project or grant change

## Goal
Show an administrator the effective accounts, tools and limits before and after a change, so that widening access is
visible before it is saved.

## Scope
- A dry-run endpoint in the admin API and a confirmation step in the panel, both using the real resolver (`computeAccess`), never a second implementation.
- For a project change: the grants it affects, with what each gains or loses.

## Acceptance criteria
- [ ] The preview equals the access resolved after saving (property test on SQLite and D1).
- [ ] Bounded work on a project with many grants; the response says when the list is cut.
- [ ] Same role checks as the change itself; no key material in the answer.

## Security notes
T3, T14. Not an MCP tool (T23).

## Docs to update
- `docs/reference/admin-api.md` (generated), `docs/guide/admin-panel.md`.

## Out of scope
- Approval workflows for access changes.
