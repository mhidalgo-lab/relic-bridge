---
id: P9-04
title: Per-project field policies for returned data
phase: 9
status: todo
priority: medium
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-04 — Per-project field policies for returned data

## Goal
Secret patterns are redacted today, but personal or business data in logs and attributes is returned as is and reaches
the MCP client and its model provider. Let an operator say which fields never leave the server.

## Scope
- An ADR first: field deny or allow list, masking or a keyed hash, and how a policy treats raw NRQL (aliases, `SELECT *`, functions over a field, `FACET`).
- Per-project policy applied in one place to both the text and `structuredContent`.
- A preview in the admin panel against sample rows.

## Acceptance criteria
- [ ] Text and structured output are always filtered alike (property test).
- [ ] The policy is part of the query-cache key; a policy change never serves older, unfiltered rows.
- [ ] The docs state plainly what the policy cannot catch, such as personal data inside a free-text log message.

## Security notes
T6, T8, T21. A policy that can be bypassed by renaming a field in NRQL is worse than none: the ADR must settle this before any code.

## Docs to update
- `docs/security/data-protection.md`, `docs/guide/output-formats.md`, `docs/THREAT_MODEL.md`.

## Out of scope
- Detecting personal data automatically.
