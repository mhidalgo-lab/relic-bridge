---
id: P9-01
title: Service levels and error budgets
phase: 9
status: todo
priority: high
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-01 — Service levels and error budgets

## Goal
Answer "are we meeting our objective, and how fast are we spending the error budget?". Today the tools show whether a
metric changed, not whether that matters for the service's own objective. No tool reads service levels.

## Scope
- `list_service_levels`: the indicators (SLIs) and objectives (SLOs) of one entity, or of the accounts in scope.
- `analyze_error_budget`: attainment, budget left and burn rate over a short and a long window, per objective.
- Sources: `entity.serviceLevel.indicators` in NerdGraph (id, name, `resultQueries.indicator.nrql`) and the
  `newrelic.sli.valid` / `newrelic.sli.bad` metrics filtered by `sli.id`
  ([consume SLM](https://docs.newrelic.com/docs/service-level-management/consume-slm),
  [NerdGraph SLM](https://docs.newrelic.com/docs/apis/nerdgraph/examples/nerdgraph-slm)). Check both against a real account
  first and record the facts in `docs/RESEARCH.md`.
- Decide whether this is one tool or two after measuring the tool-list budget (`docs/dev/evals.md`).

## Acceptance criteria
- [ ] No data, no valid events and "objective met" are three different answers; missing data is never reported as healthy.
- [ ] Burn rate and remaining budget are unit-tested against hand-computed values, including a target of 100%.
- [ ] Objectives with different rolling windows on one indicator are reported separately.
- [ ] Eval cases added; tool-list budget respected; negative authorization tests for accounts outside the grant.

## Security notes
T3 (an indicator's data account may differ from the entity's account: check it against the grant), T4 (never run the
NRQL text NerdGraph returns; build the query from `sli.id`), T6 (names are untrusted data).

## Docs to update
- `docs/reference/tools.md` (generated), `docs/RESEARCH.md`, `docs/THREAT_MODEL.md`.

## Out of scope
- Creating or changing service levels.
