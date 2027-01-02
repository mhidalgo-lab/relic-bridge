# Releasing

Releases run in the workflow the bridge servers share, [mhidalgo-lab/bridge-release](https://github.com/mhidalgo-lab/bridge-release)
(called from `.github/workflows/release.yml`, pinned by commit; Renovate updates the pin). The jobs that can mint an OIDC
token never check out this repository or run its code (THREAT_MODEL T18), and a version goes live only after **two**
approvals. Nothing is published until the repository variable `RB_RELEASE_ENABLED` is `true`.

## Flow

Pull requests that change the published package (`apps/cli` or a workspace package bundled into it) add a changeset
naming `relic-bridge` (`pnpm changeset`). Then a release takes three actions:

1. **Merge the version PR** (`chore(release): version packages`). It opens by itself while changesets wait on `main`.
   PRs opened with the workflow token do not trigger CI: close and reopen it to run the checks, then merge it.
2. **Approve the `release` environment** on the *Release* run that the merge started. By then the package and the image
   are built, tested and scanned.
3. **Approve the staged version on npmjs.com** with 2FA (*Staged Packages*), after comparing its integrity with the one
   in the job summary. The run waits for it, up to an hour.

The same run then creates the GitHub Release (tarball, SBOM, `server.json`, `SHA256SUMS` and the Sigstore bundle),
publishes the image (`X.Y.Z`, `X.Y` and `latest`; amd64 and arm64; signed, with SBOM and provenance) and lists the
version in the MCP Registry. **Verify every channel** fails the run unless npm, the GitHub Release, the image and the MCP
Registry all have the version. There is no second run.

If a run is red, *Re-run failed jobs*, or run *Release* again on the same branch (`gh workflow run release.yml`). Both are
safe: what is already published is skipped. The
[shared README](https://github.com/mhidalgo-lab/bridge-release#when-a-run-is-red) lists the cases.

**Dependency updates.** Renovate pull requests carry no changeset. Once a version is released everywhere, the workflow
compares what the package ships with its tag: the third-party `dependencies` of `apps/cli` and of the workspace packages
bundled into it, and the Docker runtime image (the last `FROM` of `Dockerfile`). On a difference it opens the version PR
with a `relic-bridge` patch that lists the changes. Dev tooling, `site/`, `apps/worker`, the build image and
transitive-only updates do not count: write a changeset by hand for one that matters.

## What this repository provides

- `pnpm version-packages`: `changeset version`, `release.ts sync-version` (the version in `packages/core/src/version.ts`,
  `server.json`, the plugin manifests and the version `plugins/relic-bridge/launch.mjs` pins; `pnpm lint` checks them) and
  the database fixture below.
- `pnpm release:check`: what must pass before the package is packed. It leaves the build without test hooks in place.
- `pnpm smoke:docker --image <tag>`: the test of the built image (`scripts/docker-smoke.sh`).
- `Dockerfile`: the build stage runs on the builder's platform and the last stage only copies files, so arm64 needs no
  emulation.

### Changesets and the DB fixture of a new minor (P8-84)

- **Changesets name `relic-bridge` only.** It is the only package changesets versions: the workspace packages are
  private (`privatePackages.version: false`) and `@relic-bridge/worker` is ignored. A changeset for any of them is never
  consumed and blocks the release (#252), so `node scripts/release.ts check-changesets` (part of `pnpm lint`) refuses it
  and names the package to use.
- **Every published minor has a DB upgrade fixture** (`packages/storage/test/fixtures/db/v<minor>.json`, P8-05) and
  `gen-db-fixtures.ts --check` fails once the tag of a minor exists without one (#258). The version PR writes it:
  `pnpm version-packages` ends with `gen-db-fixtures.ts --next-release`, which, when the new version is a stable `X.Y.0`
  whose minor has no fixture, writes `vX.Y.json` from the migrations of the build (the tag points at the version PR's
  merge commit, so these are the migrations that ship) and rewrites `db-fixtures.generated.ts`, the list the upgrade
  tests import. The version PR is regenerated on every push to `main`, so a migration merged in the meantime lands in
  the fixture too. `pnpm release:check` runs `gen-db-fixtures.ts --check-release` and stops the release if
  the fixture of that minor is missing or records other migrations than the build (this also stops a patch release
  that adds a migration). After the tag exists, `--check` compares the fixture with the tag as before.
- Fallback, if a minor was ever published without its fixture: fetch the tags (`git fetch --tags`), run
  `pnpm db:fixtures` and commit the new `v<minor>.json` and `db-fixtures.generated.ts` in a pull request.

## What a pull request proves about the image

The `Docker` workflow builds the package and the image with the same shared build as a release, for amd64 and arm64, and
scans **both** images (a fixable high or critical vulnerability fails the job, as in a release: update the base image
digest first). It also runs weekly. `scripts/docker-smoke.sh` runs the amd64 image hardened (read-only root, no
capabilities, non-root) next to a local HTTPS stand-in for `api.newrelic.com` (`scripts/docker-smoke/fake-nerdgraph.mjs`,
trusted through `NODE_EXTRA_CA_CERTS`), then, using only the image: checks `/health`, refuses a foreign `Host`, runs
`db backup`, creates a credential, project, grant and device token with the CLI, and lists tools over MCP with that token
(and gets `401` without it). Run it locally with
`docker build -t relic-bridge:dev . && pnpm smoke:docker --image relic-bridge:dev` (needs docker, jq, openssl; it needs no
bind mounts or published ports, so it also works against a remote Docker daemon).

The compose example was also run once with a local Caddy (internal CA) in front of the image (P2-19): `/health`
answered over TLS and Caddy waited for the server's health check. That is a manual check; repeat it when
`deploy/` changes.

## Repository settings

Workflow code cannot enforce these, so check them once, and again after any repository transfer or settings reset.
Settings are an owner decision (THREAT_MODEL T13, T18).

| Setting | Required value | Why |
| --- | --- | --- |
| Environment `release` | **Required reviewers**: at least one maintainer. | Staging on npm waits for this approval, the first of two. Without reviewers the gate is a no-op. |
| Environment `release` | **Deployment branches**: selected branches, `main` and `release/*` (no "all branches"). | A workflow on another branch must not obtain the approval prompt or the environment's permissions. `release/*` is safe only together with the `release/*` ruleset below (P8-68). |
| Repository variable `RB_RELEASE_ENABLED` | `true` | Every build and publish job is skipped without it. |
| npm trusted publisher | `npm trust github relic-bridge --repo mhidalgo-lab/relic-bridge --file release.yml --env release --allow-stage-publish` (no `--allow-publish`) | npm checks the calling workflow, so this repository's `release.yml`, not the shared one. Nothing can publish directly. |
| npm package publishing access | "Require 2FA and disallow tokens" | No token can publish. |
| Branch ruleset on `main` | Pull request required, status checks required, no force push, no deletion. | The release runs for what is on `main`. |
| Branch ruleset `release/*` | Same rules as `main`; creation restricted to maintainers. | A backport release runs for what is on `release/x.y` (P8-68); without the ruleset anyone with write access could push a branch that reaches the `release` environment. |
| Tag ruleset `v*` | Only maintainers can create; no update, no deletion. | The plan trusts that `v<version>` points at the released commit. |
| Environment `live` | **Deployment branches**: only `main`; required reviewers. | `Live` is a manual workflow that holds `RB_LIVE_API_KEY`: a dispatch from a feature branch must not reach the secret (P8-07). |
| Actions permissions | Default `GITHUB_TOKEN` read-only; allow GitHub Actions to create pull requests (the version PR); actions pinned by SHA. | Each job declares its own permissions. |
| GHCR package `relic-bridge` | Visibility public, linked to this repository, Actions write access only from this repository. | Consumers verify signatures; nobody should push by hand. |

The MCP Registry needs no setup: GitHub OIDC proves the `io.github.mhidalgo-lab/*` namespace.

## Backport releases (`release/x.y`, P8-68)

From 1.0 the previous minor gets security fixes for a while (`docs/guide/versioning.md`). A backport ships from a
`release/x.y` branch that is created only when it is needed, from the newest tag of that minor, and is never kept in
advance. The same workflow runs, with the same three actions, artifacts and checks. It never becomes the default:

- `release/1.2` can only release `1.2.z`. Any ref other than `main` and `release/<major>.<minor>` fails the plan.
- npm dist-tag `release-1.2`, never `latest`: `npm install relic-bridge` keeps resolving to the newest minor, and users of
  the old line install `relic-bridge@release-1.2` or an exact version. The GitHub Release is not marked latest.
- Image tags `1.2.4` and `1.2`, never `latest`.
- Not listed in the MCP Registry, which clients use to find the newest version (decision, P8-125).

Procedure (example: security fix for 1.2 while `main` is on 1.3):

1. Fix on `main` first, in a normal pull request with a `relic-bridge` patch changeset, and release it as `1.3.z`.
2. Create the branch from the newest 1.2 tag (maintainer): `git fetch --tags && git push origin v1.2.3^{commit}:refs/heads/release/1.2`.
   Check the `release/*` ruleset applies to it (Settings, Rules, Rulesets).
3. The branch runs its own copy of the pipeline. If its tag is older than P8-131, first bring `release.yml`, `docker.yml`,
   the scripts `release:check` and `smoke:docker`, `scripts/release.ts`, `scripts/gen-db-fixtures.ts`,
   `scripts/docker-smoke.sh` and `Dockerfile` up to date with `main`.
4. Cherry-pick onto a work branch and open a pull request **into `release/1.2`**:
   `git switch -c backport/1.2-<slug> origin/release/1.2 && git cherry-pick -x <sha>`. Keep the changeset (patch only;
   no migration, versioning policy). The same CI checks run as for `main`.
5. After the merge the version PR opens against `release/1.2`. From there it is the [flow](#flow) above.
6. Bring the `1.2.4` CHANGELOG section to `main` only if you want it listed there (optional, normal pull request).
7. Retire the branch when the minor leaves the support window: stop merging into it and remove it from the
   supported-versions table. The ruleset forbids deletion; delete it only by editing the ruleset, as an owner decision.

No backport has been released yet with this workflow: its rules are tested in the shared repository, and the first real
one is the first full run.
