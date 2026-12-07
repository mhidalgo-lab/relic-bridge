---
id: P8-123
title: Run the macOS/Windows SQLite matrix outside pull requests
phase: 8
status: review
priority: medium
depends_on: []
adr: []
owner: claude-agent
---

# P8-123 — Run the macOS/Windows SQLite matrix outside pull requests

## Goal
Stop the `SQLite adapter (macos-latest, Node 24)` job from leaving pull requests pending for most of an hour. When Renovate
rebases many PRs at once, the macOS jobs wait for a scarce runner and are cancelled without running a step (2026-12-07:
runs of 21 to 53 minutes with no runner, while a job that does start takes about a minute). The job is not a
required check, so it never blocked a merge, but it kept every Renovate PR looking unfinished.

## Scope
- `ci.yml`: `sqlite-os` runs only when `github.event_name != 'pull_request'`; the workflow gains a weekly `schedule`
  and `workflow_dispatch`, so pushes to `main`, the weekly run and manual runs cover macOS and Windows.
- `scripts/test/ci-runners.test.ts` asserts the triggers and the job condition.

## Acceptance criteria
- [x] Pull requests no longer start the macOS/Windows matrix; pushes to `main`, the weekly run and manual runs do.
- [x] A test fails if the condition or the triggers are removed.
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.

## Security notes
T18: no new permissions, actions or runners; the scheduled run uses the workflow's read-only token.

## Docs to update
- None beyond this task file (the workflow comments explain the condition).

## Out of scope
- A higher `timeout-minutes`: it counts only once a runner starts the job, so it would not change the queue wait.
