---
id: P9-05
title: Deployment check for CI pipelines
phase: 9
status: todo
priority: low
depends_on: [P8-06]
adr: []
owner: ""
---

# P9-05 — Deployment check for CI pipelines

## Goal
Run the existing deployment impact analysis from a pipeline and get a pass, fail or "not enough data" answer with its
evidence.

## Scope
- A CLI command around `analyze_deployment_impact` with thresholds as flags, JSON output and documented exit codes.
- An example GitHub Actions job.

## Acceptance criteria
- [ ] "Not enough data" has its own exit code and is never a pass.
- [ ] Waiting for the post-deployment window is bounded and configurable.
- [ ] No write to New Relic and no rollback.

## Security notes
T7/T8: the key comes from the environment only and never appears in output or JSON evidence.

## Docs to update
- `docs/reference/cli.md`, a new guide page.

## Out of scope
- Automatic rollback; a published GitHub Action.
