---
id: P9-07
title: Deliver audit events to an external destination
phase: 9
status: todo
priority: low
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-07 — Deliver audit events to an external destination

## Goal
Audit rows live in the same database as everything else and ordinary rows are best-effort. Operators who need retention
off the host should be able to send them elsewhere, and see when rows were lost.

## Scope
- An outbox table with retry, backpressure and a size bound; an HTTPS destination first.
- A counter of lost or dropped rows in the panel and in self-monitoring.

## Acceptance criteria
- [ ] The synchronous `write.intent` row before a mutation is unchanged.
- [ ] A slow or dead destination never slows a tool call; the outbox stays within its bound.
- [ ] Works on `serve` (timer) and the Worker (scheduled handler).

## Security notes
T17 (this strengthens it), T8 (no telemetry bodies or secrets in events). The destination is operator configuration: never
taken from a request, and guarded against server-side request forgery.

## Docs to update
- `docs/guide/audit-log.md`, `docs/security/logging.md`, `docs/THREAT_MODEL.md`.

## Out of scope
- Vendor-specific log integrations.
