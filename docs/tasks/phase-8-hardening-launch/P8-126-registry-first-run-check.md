---
id: P8-126
title: Confirm the MCP Registry listing and egress allowlist after the first release
phase: 8
status: todo
priority: medium
depends_on: [P8-125]
adr: []
owner: ""
---

# P8-126 — Confirm the MCP Registry listing and egress allowlist after the first release

## Goal
P8-125 added the `registry` job to `release.yml`; the outcome of its first real run can only be checked after a
release. Record that the version is listed and that the job's blocked-egress allowlist holds, so the job is verified
by a real run and not only by tests and local checks.

## Scope
- After the first release run that reaches the `registry` job: check the listing
  (`curl "https://registry.modelcontextprotocol.io/v0/servers?search=relic-bridge"`) and record version, date and run
  id in `docs/guide/registry-listing.md`.
- Read the harden-runner agent log of that job (*Post* step): every `endpoint called` must be in the allowlist. Record
  the run id in `docs/dev/releasing.md` (*Egress allowlist*) as for the 0.10.0 runs; if a host was blocked, add that
  exact host in the same pull request (and to `scripts/test/workflow-hardening.test.ts`).
- If the run teaches something new about `mcp-publisher` or the registry, add it to `docs/RESEARCH.md` §30.

## Acceptance criteria
- [ ] The listing shows the released version; recorded with the date and run id in `docs/guide/registry-listing.md`.
- [ ] The job's harden-runner log shows no blocked endpoint, or the missing host is added; run id recorded in
      `docs/dev/releasing.md`.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass.

## Security notes
THREAT_MODEL T18: confirms the blocked-egress allowlist of a job holding `id-token: write` (P8-69) from a real run.
No new permission or secret.

## Docs to update
- `docs/guide/registry-listing.md`, `docs/dev/releasing.md`; `docs/RESEARCH.md` §30 if something new is learned.

## Out of scope
- Changes to the job itself beyond a missing allowlist host (new task).
