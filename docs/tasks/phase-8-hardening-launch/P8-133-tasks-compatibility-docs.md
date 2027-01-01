---
id: P8-133
title: Client compatibility page - Tasks are served on stdio and pass-through
phase: 8
status: review
priority: low
depends_on: [P7-22]
adr: []
owner: claude-agent
---

# P8-133 — Client compatibility page: Tasks are served on stdio and pass-through

## Goal
`docs/reference/client-compatibility.md` still says MCP Tasks are offered on HTTP project routes only. P7-22 added stdio
and the pass-through route, and `docs/guide/clients.md` already says so. The two pages must agree.

## Scope
- Correct the "MCP Tasks" section: where Tasks are served, where the records live, and the test behind each row.

## Acceptance criteria
- [x] The page matches `docs/guide/clients.md` and the code (`apps/cli/src/stdio.ts`, `packages/http-app/src/app.ts`).
- [x] Every test file named in the section exists and covers that route.

## Security notes
none (docs only).

## Docs to update
- `docs/reference/client-compatibility.md`.

## Out of scope
- Real-client checks (rows marked **M**).
