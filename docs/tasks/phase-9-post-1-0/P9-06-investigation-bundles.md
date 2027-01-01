---
id: P9-06
title: Reproducible investigation bundles
phase: 9
status: todo
priority: low
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-06 — Reproducible investigation bundles

## Goal
Export what an investigation looked at (time windows, queries, links, freshness, partial results, findings) so that
another engineer can repeat it.

## Scope
- Collect real requests first: the reports and prompts may already be enough.
- A versioned JSON format, and a CLI command that runs its queries again.

## Acceptance criteria
- [ ] Absolute time windows; partial and failed sections kept as such.
- [ ] Running a bundle uses the permissions of whoever runs it, never those of its author.

## Security notes
T3, T4 (queries in an imported bundle are untrusted input and go through the same limits), T8 (redaction before export).

## Docs to update
- A new guide page, `docs/THREAT_MODEL.md`.

## Out of scope
- Storing bundles on the server.
