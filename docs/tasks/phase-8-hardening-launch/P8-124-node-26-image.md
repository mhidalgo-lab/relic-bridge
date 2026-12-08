---
id: P8-124
title: Move the Docker image and the dev default to Node 26
phase: 8
status: review
priority: medium
depends_on: []
adr: []
owner: claude-agent
---

# P8-124 — Move the Docker image and the dev default to Node 26

## Goal
Run the server image on Node 26, the current LTS line, and make it the default for development. Renovate's PR #393 could
not do it alone: Node 25 and later no longer bundle corepack, so `RUN corepack enable` failed (exit 127), and it left the
distroless runtime on Node 24.

## Scope
- `Dockerfile`: build stage `node:26-trixie-slim`, runtime `gcr.io/distroless/nodejs26-debian13:nonroot`, both by
  digest; fetch the `corepack` 0.36.0 tarball pinned by sha256 (`ADD --checksum`) and run its `enable`
  (first done with `npm install --global`, which OpenSSF Scorecard flagged as unpinned: code scanning alert #35).
- `.nvmrc` → 26.
- `renovate.json`: hold `@types/node` below 25, so the typings match the oldest supported Node (`engines.node`
  `>=24.11.0`, unchanged) and never offer an API Node 24 lacks.
- Corepack note in the contributor and source-install instructions.

## Acceptance criteria
- [x] The image builds locally on Node 26 and its smoke test passes (CI `Build, scan and smoke-test the image`).
- [x] The runtime image is Node 26 (`/nodejs/bin/node --version`).
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.
- [x] The npm package's `engines.node` stays `>=24.11.0`; CI still tests Node 24 and 26.

## Security notes
T18: one more registry download in the build stage (`corepack` 0.36.0, pinned by sha256); the runtime stage is unchanged in
shape (distroless, non-root, digest-pinned). THREAT_MODEL §5a updated.

## Docs to update
- `CONTRIBUTING.md`, `README.md`, `docs/guide/self-hosting.md`, `docs/guide/cloudflare-deploy.md` (corepack on Node 25+,
  image base), `docs/RESEARCH.md` (Docker image facts), `docs/THREAT_MODEL.md`.

## Out of scope
- Raising `engines.node` or dropping Node 24 from the CI matrix.
- The `node-version: '24'` of the release, security and e2e workflows (they test the minimum supported version).
