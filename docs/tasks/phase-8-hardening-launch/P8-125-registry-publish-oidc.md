---
id: P8-125
title: Publish to the MCP Registry from the release workflow (GitHub OIDC)
phase: 8
status: review
priority: medium
depends_on: []
adr: []
owner: "claude"
---

# P8-125 — Publish to the MCP Registry from the release workflow (GitHub OIDC)

## Goal
Every release lists its version in the [MCP Registry](https://registry.modelcontextprotocol.io) without a maintainer
step and without a long-lived token. Today publishing is manual and needs a personal access token with `read:org`: the
browser login (`mcp-publisher login github`) cannot publish the organization namespace `io.github.mhidalgo-lab/*`
([RESEARCH §30](../../RESEARCH.md), [registry-listing guide](../../guide/registry-listing.md)). GitHub Actions OIDC
(`mcp-publisher login github-oidc`) proves the organization from the workflow's identity and needs no secret.
agility-bridge plans the same job as its P9-31; whichever lands first is the model for the other.

## Background
- Registry docs: [GitHub Actions](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/github-actions.mdx),
  [authentication](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx),
  [CLI commands](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/cli/commands.md). The job
  needs `id-token: write`; `mcp-publisher` binds the OIDC token's audience to the registry URL.
- `server.json` (schema `2025-12-11`) is kept equal to the CLI version by `node scripts/release.ts sync-version`; the
  npm package's `mcpName` is `io.github.mhidalgo-lab/relic-bridge`. `mcp-publisher validate` 1.8.23 accepted
  `server.json` 0.13.2 on 2026-12-08. Nothing has been published to the registry yet.
- The registry validates that the version exists on npm, so publishing must follow the npm approval (the version is
  only *staged* until the owner approves it on npmjs.com).

## Scope
- A `registry` job in `.github/workflows/release.yml`, separate from `publish`. It runs on `main` only in the run that
  finds the version live on npm (`plan` mode `release`); in mode `publish` the version is only staged and the registry
  would refuse it. It sits behind the same `release` environment approval and `RB_RELEASE_ENABLED`, with only
  `contents: read` and `id-token: write`, and runs no project code (T18).
- `mcp-publisher` pinned to an exact release in a Renovate-tracked variable and verified before it runs: the archive's
  Sigstore bundle with `cosign verify-blob` against the registry's release workflow identity, or a SHA-256 pinned in
  the workflow (the existing "verified against a sha256 pinned in the workflow" rule in
  `scripts/test/workflow-hardening.test.ts`).
- Before publishing: `server.json`'s versions equal the release version, `mcp-publisher validate` passes, and the
  version is not already listed (`GET /v0/servers?search=relic-bridge`); an already listed version is a notice and a
  success, never a second publish, so reruns are safe.
- harden-runner with `egress-policy: block` and only the endpoints the job needs (the registry API, the publisher's
  release download, the OIDC token endpoint): every job holding `id-token: write` must block (P8-69).
- Backports (`release/x.y`, P8-68): decide and document whether a backport patch is published to the registry and how
  the registry orders it against a higher version; until decided, the job runs only on `main`.

## Acceptance criteria
- [x] The job is skipped on pull requests, on runs that publish nothing, when the version is only staged on npm
      (mode `publish`), and on `release/*`.
- [x] A rerun after a successful publish reports the version as already listed and succeeds without publishing.
- [x] A `server.json` whose version differs from the release version fails the job before any login.
- [x] A tampered or unverifiable `mcp-publisher` archive fails the job before it runs.
- [x] The job holds no token or secret; it authenticates with `login github-oidc` only.
- [x] `scripts/test/workflow-hardening.test.ts` and `scripts/test/release.test.ts` cover the new job (pins, blocked
      egress, permissions, conditions) and pass.
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.
- [x] ~~After the first real run, the listing shows the version, recorded with the date in
      `docs/guide/registry-listing.md`.~~ Moved to P8-126: it can only be checked after a release.

## Security notes
THREAT_MODEL T18 (malicious dependency or compromised Action): a new binary runs in a release job holding `id-token:
write`. Mitigations: exact pin plus Sigstore or checksum verification before execution, its own job with no other write
scope and no project code, the `release` approval, blocked egress. T13 (release settings): no new repository setting is
needed (OIDC, no secret); the environment rules in `docs/dev/releasing.md` still apply. Update T18 in the same PR. No New
Relic key or user data is involved.

## Docs to update
- `docs/dev/releasing.md` (the registry step, reruns, egress).
- `docs/guide/registry-listing.md` (the manual token path becomes the fallback).
- `docs/THREAT_MODEL.md` T18.
- `docs/RESEARCH.md` §30 if the live run teaches something new (date and source).

## Out of scope
- A `remotes` entry for hosted deployments (every deployment has its own URL).
- Plugin marketplaces and Anthropic's directory (owner submissions).
- agility-bridge (its own P9-31).

## Notes (implementation)
- Already-listed check uses the exact `GET /v0/servers/<name>/versions/<v>` (200 / 404) instead of `?search=`, which is
  a substring match ([RESEARCH §30](../../RESEARCH.md)).
- Both verifications, not one: the sha256 pin (Renovate bumps tag and digest) and `cosign verify-blob` against the
  registry's release workflow for that tag, so a Renovate bump to an archive the registry did not sign still fails.
- Backports: decided not to list them (`docs/dev/releasing.md`, *MCP Registry listing*); the job stays `main`-only.
- The job keys on `publish`'s `live-on-npm` output, not on `plan` mode `release`: a "Re-run failed jobs" after the npm
  approval reuses mode `publish` but creates the GitHub Release, and a mode guard would leave that version unlisted.
- Registry and download calls are bounded (`--max-time`) and retried (timeouts, 408/429/5xx).
- Egress allowlist checked on 2026-12-08 through a logging proxy (cosign `verify-blob`, `mcp-publisher validate`) and
  the publisher's OIDC login source; the first release run confirms it (P8-126).
