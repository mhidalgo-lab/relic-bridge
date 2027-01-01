---
id: P9-08
title: Readiness check next to /health
phase: 9
status: todo
priority: medium
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-08 — Readiness check next to /health

## Goal
`/health` answers `ok` without looking at anything, which is right for liveness. An orchestrator also needs to know whether
this instance can serve: storage reachable, migrations applied, master key loaded.

## Scope
- `/ready` on `serve` and the Worker, with the result cached for a few seconds and a short storage timeout.
- The container image and the self-hosting guide say which probe to use for what.

## Acceptance criteria
- [ ] 200 or 503 with a fixed body: no reason, version or configuration for an unauthenticated caller; the reason is logged.
- [ ] Never calls New Relic; an upstream outage does not make the instance unready.
- [ ] A flood of requests causes at most one storage read per cache period; the route is in the route-table guard.

## Security notes
T20 (an unauthenticated route that touches storage), T8 (no internals in the answer).

## Docs to update
- `docs/guide/self-hosting.md`, `docs/guide/observability.md`, `docs/THREAT_MODEL.md` section 5.

## Out of scope
- Reporting New Relic degradation.
