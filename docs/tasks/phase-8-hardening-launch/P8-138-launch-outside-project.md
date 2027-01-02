---
id: P8-138
title: Start the server outside the open project folder
phase: 8
status: review
priority: high
depends_on: []
adr: []
owner: "claude (agent)"
---

# P8-138 — Start the server outside the open project folder

## Goal
An MCP client starts stdio servers in the open project, and npx started there runs programs which that folder brings
along, with the New Relic key. Neither the plugins nor the documented entries may do that.

## Scope
- `plugins/relic-bridge/launch.mjs` for both plugin formats, with a pinned version that `sync-version` keeps in step.
- Guides and READMEs start the installed program.
- `doctor --client-configs` warns about npx entries.

## Acceptance criteria
- [x] Both plugin MCP files start the launcher (`scripts/test/claude-plugin.test.ts`, `agent-plugin.test.ts`).
- [x] A planted `npx`, `node` and `sh` in `node_modules/.bin` do not run (`apps/cli/test/doctor-clients.test.ts`,
  skipped on Windows).
- [x] No snippet but the Claude Desktop `mcp-remote` one starts npx.
- [x] `pnpm lint` fails when the launcher pins another version.

## Security notes
T36.

## Docs to update
- `README.md`, `apps/cli/README.md`, `AGENTS.md`, `docs/guide/`, `docs/reference/cli.md`, `docs/THREAT_MODEL.md`.

## Out of scope
- Windows: the test and the check of how clients find `node` there.
