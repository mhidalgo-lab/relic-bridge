---
id: P8-131
title: Release through the workflow the bridge servers share
phase: 8
status: review
priority: medium
depends_on: []
adr: []
owner: "claude (agent)"
---

# P8-131 — Release through the workflow the bridge servers share

## Goal
Each bridge server had its own release pipeline, with different steps to remember; one of them lost two Docker images
that way. All of them now use `mhidalgo-lab/bridge-release`, so a release is the same three actions everywhere and ends
in one run.

## Scope
- `release.yml` calls the shared workflow and `docker.yml` its build, both pinned by the same commit.
- `scripts/release.ts` keeps `sync-version` and `check-changesets`; the rest of its logic, and its tests, are in the
  shared repository.
- `pnpm release:check` and `pnpm smoke:docker`, which the shared workflow calls.
- Runtime dependency updates open the version PR without a hand-written changeset.

## Acceptance criteria
- [x] `release.yml` only calls the shared workflow, from `main` and `release/*`, behind `RB_RELEASE_ENABLED`
  (`release.test.ts`).
- [x] A release still stops without the DB fixture of its minor, and packs the build without test hooks
  (`release:check`, `release.test.ts`).
- [x] Backports keep their rules: own minor only, dist-tag `release-x.y`, never `latest`, not in the MCP Registry (tests in
  the shared repository).
- [x] The verification guides say who signs and which flags that needs.

## Security notes
T18: see the P8-131 row in THREAT_MODEL. No new secret or setting; npm's trusted publisher still names `release.yml`.

## Docs to update
- `docs/dev/releasing.md`, `docs/guide/verify-release.md`, `docs/guide/self-hosting.md`, `CONTRIBUTING.md`,
  `docs/THREAT_MODEL.md`.

## Out of scope
- Releasing: the first release through the shared workflow is the owner's.
