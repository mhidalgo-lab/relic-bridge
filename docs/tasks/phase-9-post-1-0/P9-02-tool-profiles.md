---
id: P9-02
title: Named tool profiles
phase: 9
status: todo
priority: medium
depends_on: [P8-06]
adr: [0015]
owner: ""
---

# P9-02 — Named tool profiles

## Goal
Let an operator pick a short, purpose-built tool list (for example on-call, APM or platform) by name. The full list costs
about 15k tokens per conversation, and a shorter one may also lead agents to the right tool sooner.

## Scope
- **Measure first:** run `pnpm eval:tools` with the full list and with each candidate profile. Stop here if there is no clear gain in first-call rate, tokens or cost.
- Profiles as named constants in `packages/core`, usable in `RB_TOOLS`, YAML `tools:` and the project and grant forms.
- A profile expands to explicit tool names when it is saved, or is stored by name: decide, because it changes what an upgrade that adds a tool does to existing grants.

## Acceptance criteria
- [ ] The measurement is recorded in `docs/dev/evals.md`.
- [ ] A profile only narrows: effective tools are still catalogue ∩ project ∩ grant (property test).
- [ ] No profile contains a write tool; composite tools come with the tools they call, or the form warns.

## Security notes
T2/T3: a profile is never a way to gain a tool. Write tools still need their own name (ADR-0015).

## Docs to update
- `docs/guide/configuration.md`, `docs/guide/admin-panel.md`, `docs/guide/access-model.md`.

## Out of scope
- Choosing a profile automatically per question.
