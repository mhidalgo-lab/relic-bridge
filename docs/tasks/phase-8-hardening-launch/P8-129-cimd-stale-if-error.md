---
id: P8-129
title: Client metadata documents survive transient fetch failures for clients in use
phase: 8
status: review
priority: high
depends_on: []
adr: [0012]
owner: "claude"
---

# P8-129 — Client metadata documents survive transient fetch failures for clients in use

## Goal
On a Worker deployment, about 30% of the fetches of a client metadata document hosted on `github.com` were answered
`429` (rate limiting of Cloudflare's shared egress), so the client's refreshes and authorizations failed with
`400 invalid_client` whenever its cached record had expired. A client people already use must keep working through
such transient failures, without caching errors or trusting documents that were read and refused.

## Scope
- `ClientMetadataError.transient`: true for timeouts, network failures and `408`/`429`/`5xx`; false for everything
  read and refused (other statuses, redirects, media type, size, JSON, validation).
- `resolveClient` (stale-if-error): a client in use (`cimdInUse`) keeps its last validated record in shared `kv`
  (`oauth-cimd-last:<sha256(client id)>`) for `CIMD_STALE_TTL_S` (24 h) from the fetch that validated it, written on
  every successful fetch while in use and when a client becomes in use (`markCimdUsed`). On a transient failure that
  copy is put back as the client record for `CIMD_MIN_TTL_S` (so the document is tried again soon) and a warning names
  the reason and the client host.
- Removing a client (`oauthClients.remove`) deletes the copy.

## Acceptance criteria
- [x] A client in use refreshes through `429`, `503` and a network failure; a `404` or a changed document still refuses
  it; a fresh fetch renews the copy; once the copy is gone a `429` refuses again (`authz/oauth-suite.ts`, every host).
- [x] A client never used has no copy and is refused on a `429`.
- [x] Removing the client deletes the copy (`authz/oauth-clients-suite.ts`).
- [x] Which failures are transient is unit tested (`oauth-clients.test.ts`).
- [x] Logs carry the client host only, never the client id's path or the document.
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.

## Security notes
T11: nothing new is fetched and errors are still never cached. The copy is a record that passed validation, used only
for a client that completed a token exchange (or whose refresh token names its grant), only after a transient failure,
and at most 24 h after its last successful fetch (the longest cache lifetime a document may already ask for). The
operator allow-list (`RB_OAUTH_CIMD_HOSTS`) is still checked before the cache, so narrowing it applies to the copy too.
Residual: a publisher that answers only `429`/`5xx` keeps its last validated document working for up to 24 h.

## Docs to update
- `docs/THREAT_MODEL.md` (T11 rows), `docs/dev/oauth.md` (Client registration: stale-if-error).

## Out of scope
- Honouring `Retry-After` or backing off fetches per host. Lengthening the cache lifetime of documents.
