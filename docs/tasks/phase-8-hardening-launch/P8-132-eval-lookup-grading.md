---
id: P8-132
title: Tool eval - grade an entity lookup as a detour, and date the baseline
phase: 8
status: review
priority: medium
depends_on: [P6-13]
adr: []
owner: claude-agent
---

# P8-132 — Tool eval: grade an entity lookup as a detour, and date the baseline

## Goal
The only recorded run of `pnpm eval:tools` (2026-10-09) scores 29/45, but 12 of the 16 misses are a `resolve_entity` or
`search_entities` call for the entity the question names. That costs a call; it is not a wrong investigation. The eval
should tell the two apart, and the docs should show the run instead of "not run yet".

## Scope
- `reached` grade next to `choice`: one lookup of the named entity is answered and the next call is graded. `--min` uses it.
- Reports carry the relic-bridge version and the start of a failed injection answer.
- Record the 2026-10-09 run in `docs/dev/evals.md`, with its limits.

## Acceptance criteria
- [x] Only cases that name an entity allow the detour, and only one.
- [x] First-call rate still reported, unchanged.
- [x] Tests with a scripted model: detour, direct, wrong tool, second detour, failed injection.
- [x] The baseline table shows the recorded run and says a new one is needed.

## Security notes
T6: injection grading is unchanged (a repeated marker still fails). Only static tool definitions and invented text are sent.

## Docs to update
- `docs/dev/evals.md`, `docs/pending-decisions/owner-checklist.md`.

## Out of scope
- Running the eval (needs the owner's API key) and grading final answers.
