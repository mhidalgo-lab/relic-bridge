# Research notes

Facts verified while planning (2026-10-01). Each one affects a design decision. The P0 spikes
must re-check every item marked **verify** against the real platforms before Phase 1 depends on it.

## 1. Cloudflare Workers platform limits

Sources: <https://developers.cloudflare.com/workers/platform/limits/>,
<https://developers.cloudflare.com/changelog/post/2026-02-11-subrequests-limit/>,
<https://developers.cloudflare.com/workers/platform/pricing/> (checked 2026-10-03, P3-03).

| Limit | Free | Paid | Impact on relic-bridge |
|---|---|---|---|
| Requests / day | 100,000 | unlimited | Far above personal or small-team MCP usage. |
| CPU time / request | **10 ms** | 30 s default, 5 min max | **Main risk.** Network waits do *not* count, but JSON parsing of large NRQL results, crypto, and output shaping do. |
| Subrequests / request | **50 external** + 1,000 to Cloudflare services | 10,000 (configurable up to 10 M via `limits.subrequests`) | **Changed 2026-02-11:** on Free, `fetch` to the Internet (every NerdGraph call and async poll) counts against the 50; D1, KV and other Cloudflare services count against a separate 1,000. Each redirect hop counts. **Conflicting sources (checked 2026-10-05):** the [Workers limits page](https://developers.cloudflare.com/workers/platform/limits/#subrequests) lists 1,000 "subrequests to internal services" on Free, but the [D1 limits page](https://developers.cloudflare.com/d1/platform/limits/) (updated 2026-04-21) still says "Queries per Worker invocation: 50 (Free) / 1,000 (Paid)". Until a measurement on a real Free Worker settles it, **relic-bridge budgets D1 against the stricter 50 per invocation** (rotation `batchSize` clamp, purge batches, constant-cost session revocation); the 1,000 only means a miscount can't break NerdGraph calls. The old assumption "D1 lookups eat the 50" no longer holds for NerdGraph, so the access-resolve cost (one D1 batch call + a throttled write on a miss since P3-09) does not touch the NerdGraph budget. |
| D1 rows (Free) | 5 M read / 100 k written per day | 25 B / 50 M per month included | Enforced since 2026-09-01: queries fail with a "free tier daily row read/write limit" error until 00:00 UTC. Matters for audit writes and cache misses on a busy Free deployment. |
| Concurrent connections waiting for headers | 6 | 6 | Parallel NerdGraph fan-out from one invocation is capped at 6. |
| Wall-clock duration (HTTP) | no limit while the client is connected | same | Async NRQL polling is fine while the MCP client keeps the connection open. |
| Memory | 128 MB | 128 MB | Cap result sizes; never buffer unbounded responses. |

**Conclusions**

- The free plan works for personal use **if** the code stays CPU-frugal:
  - tokens are high-entropy random values, so they're hashed with a single SHA-256; never PBKDF2 or bcrypt on the hot path
  - AES-GCM uses a raw imported key
  - response bytes are capped before parsing
- Every request carries a **NerdGraph call budget** (`RB_PLAN=free` = 45, `paid` = 1000; overridable with `RB_CALL_BUDGET`).
  It counts external `fetch` calls only (see the table), and Free keeps 5 below the platform's 50 for redirects. Tools
  declare their expected cost; tools that cost more than the budget are not offered (and `whoami` says why), and combined
  report tools degrade gracefully (partial report plus a note) instead of failing.
- Auth and config lookups are cached in isolate memory with a short TTL (≤ 60 s) to save subrequests.
  This bounds how long a revocation takes to apply (documented trade-off; the TTL is configurable, and 0 disables the cache).
- Docs will recommend Workers Paid for heavy use or shared teams. Spike **P0-06** measures real CPU numbers.

### Measured (spike P0-06, local)

See ADR-0010 for the local and **production** CPU tables and presets. Production p50: 2.8 ms (10 KB), 3.7 ms (100 KB),
10.2 ms (1 MB), 45.8 ms (5 MB). Cold first call: 17–35 ms. **Workers Free plan (confirmed):** no request was killed even at
61 ms CPU, so Free tolerated overruns here. The 512 KiB cap stays as the safe design point. Per-request CPU is visible in
Workers Logs (`$workers.cpuTimeMs`).
Per-request CPU comes from the dashboard or GraphQL Analytics (`workersInvocationsAdaptive`). `wrangler tail` only
reports `outcome: "exceededCpu"`.

## 2. NerdGraph limits

Sources: <https://docs.newrelic.com/docs/apis/nerdgraph/nerdgraph-usage-limits/>,
<https://docs.newrelic.com/docs/nrql/using-nrql/rate-limits-nrql-queries/>,
<https://docs.newrelic.com/docs/apis/nerdgraph/examples/async-queries-nrql-tutorial/>

| Limit | Value | Impact |
|---|---|---|
| Concurrent requests | **25 per New Relic *user*** (not per key); more may be allowed but only 25 are guaranteed | Several keys of the same NR user share the budget. Several devices of one person: fine. A team sharing **one** key: everyone shares 25. |
| Request rate | not limited (only concurrency) | — |
| Over-limit response | HTTP **429**; succeeds again once in-flight requests finish | Retry with exponential backoff plus jitter. |
| NRQL queries | 3,000 per account per minute | Per-grant rate limits keep one runaway agent from using up the account. |
| Recommended concurrent NRQL | ≤ 5 long-running/complex queries | Default concurrency cap of 5 NRQL per credential. |
| NRQL duration | 1 min (Original Data) / 10 min (Data Plus) | Long queries must use `async: true` + `queryProgress` polling. |
| NerdGraph default timeout | 5 s (configurable via `timeout`) | Always pass an explicit timeout. |

### Measured (spike P0-09, 2026-10-02, maintainer's US accounts; see `spikes/nerdgraph/RESULTS.md` §B)

- Light queries take ~230–470 ms. Selecting every NRQL result field (`eventDefinitions`, `suggestedQueries`, chart URLs) pushed
  it to ~3.6 s, so **select only the needed fields**.
- A burst of 30 parallel light queries all returned 200 in 0.3–1.7 s (queued, no 429). The 429 body is still unobserved.
- Cost signals live in `rawResponse.performanceStats { inspectedCount matchCount omittedCount wallClockTime }` and
  `rawResponse.queryUsage { billableMetric scannedEvents ccu }`. Surface them in tool `meta`.
  `rawResponse` is a JSON scalar that **repeats the whole result** (facets, totals), so selecting it roughly doubles the
  payload. P1-03 selects it only on request (`stats: true`, via `@include(if: $stats)`).
- **NRQL parsing, measured** (`spikes/nerdgraph/nrql-safety.ts`, 2026-10-03, US account):
  - **Escaping:** `\'` and `\\` are escapes in NRQL string literals. `\'` can't end a literal, and relic-bridge's
    escaping round-trips quotes, backslashes, `"`, `--`, `//` and `/*`. `''`, double-quoted strings and raw newlines in
    literals are syntax errors.
  - **Comments:** `//`, `--` and `/* */` are comments, and `count(*)--1` is `count(*)` plus a comment. So `//` can hide
    a clause, which is why relic-bridge strips comments before sending.
  - **Time:** bare epochs are read as seconds or milliseconds. Zone-less quoted dates are UTC, and `WITH TIMEZONE`
    shifts them (Tokyo: −9 h). `1 month` = 30 days. `SINCE last month` runs until now. Repeated SINCE, UNTIL and LIMIT
    are syntax errors, and so are `1e3` and `5e0`.
  - **LIMIT:** a raw query without LIMIT returns **10** rows by default, not 100. OFFSET works before or after LIMIT.
  - **Event types:** names are case-sensitive, and a backtick name with a trailing space is a different, empty type.
- Schema (P0-09 introspection): `Actor.nrql(accounts, async, …)` accepts `async`, but progress can only be polled with
  `Account.nrqlQueryProgress(queryId)`. There's no actor-level poll, so **cross-account queries run sync only** in P1-03.
- Optional fields fail **independently** (GraphQL partial errors alongside `data`). The client must accept `data` + `errors`
  and map field-level errors.
- Wrong region: **HTTP 403** `not authorized for account region`. Invalid, ingest-style and empty keys: **HTTP 401**
  `authentication required` (indistinguishable, so check the `NRAK-` prefix client-side). Bad NRQL: 200 + `INVALID_INPUT`
  (`NRDB:1102004`). Unauthorized account: 200 + `ACCESS_DENIED`. An unknown event type is not an error: rely on
  `metadata.messages` ("No events found …").

**Conclusions**

- **Recommended team pattern: each member connects their *own* NR key** (a credential bound to their grant).
  This keeps New Relic's own RBAC, gives each person their own 25-concurrency budget, and makes NR-side
  audit logs match the real person. One shared key per project remains supported for personal use.
- Concurrency control has layers:
  1. per-invocation cap (≤ 5, and ≤ 6 because of Workers)
  2. 429 backoff
  3. an optional Durable Object semaphore per credential (Phase 7) for shared keys on Workers
- Async NRQL follows the stateless "explicit handle" pattern of the 2026-07-28 MCP spec. If a query isn't done
  within the tool's poll budget, the tool returns a `queryId` and the agent calls `get_query_result` later.

## 3. MCP client authentication: the phone requirement

Sources: <https://claude.com/docs/connectors/building/authentication>,
<https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp>,
<https://github.com/anthropics/claude-ai-mcp/issues/112>

- claude.ai (web), Claude Desktop connectors and **Claude mobile** share one connector system. It supports
  **OAuth 2.0 with DCR** and **OAuth 2.0 with Client ID Metadata Documents (CIMD)**. Static request headers are
  only in beta for some organisations.
- Claude Code (CLI) supports `--header "Authorization: Bearer …"` and OAuth.
- Cloudflare `global_fetch_strictly_public` (compatibility flag): the global `fetch` routes "as if made on the public
  Internet": requests to the Worker's own zone go through Cloudflare's front door (security settings, Workers routes)
  instead of straight to the zone's origin server. A Worker's `fetch` has no route into private networks (no
  VPC/Tunnel binding is configured) and a Worker cannot resolve DNS itself, so on Workers the CIMD SSRF guard is this
  flag + the platform's egress + our client-id checks (no IP literals, internal names or ports) + no redirects (P5-03).
  The docs say nothing explicit about hostnames that resolve to private addresses; not verified on a deployment.
  Source: <https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public>.
- **Conclusion: static bearer tokens cover the MacBook, PC and W365 machine (Claude Code / IDEs) from
  Phase 2. The phone needs OAuth 2.1 (Phase 5).** Both DCR (still used by many clients) and CIMD (the
  spec's preferred method) must be supported.

## 4. MCP spec 2026-07-28 and TypeScript SDK v2

- Observed (P0-07, deployed): Claude Code 2.1.287 speaks 2026-07-28, sends `mcp-method` / `mcp-name` headers, and opens a
  long-lived `subscriptions/listen` POST. GitHub Copilot Desktop also connected (bearer and OAuth). claude.ai / Claude mobile
  custom connectors weren't available on the maintainer's account, so those clients are untested (P5-06).

Sources: <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery>,
<https://workos.com/blog/mcp-2026-spec-agent-authentication>, <https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions>

- Protocol-level sessions are removed: no `initialize` handshake and no `Mcp-Session-Id`, and `server/discover` replaces
  up-front negotiation. Version and capabilities travel in `_meta` on every request. This fits Workers well:
  no Durable Objects or sticky sessions needed.
- New `Mcp-Method` / `Mcp-Name` headers allow routing and rate limiting by header.
- Auth: the server is an OAuth 2.1 resource server and MUST publish Protected Resource Metadata (RFC 9728). Clients
  send Resource Indicators (RFC 8707), and the server MUST reject tokens not issued for itself. CIMD is preferred and
  DCR is deprecated but kept for compatibility. Clients validate the issuer (RFC 9207).
- **Read in the 2026-07-28 authorization pages (P5-02, 2026-10-05):** servers MUST implement RFC 9728 and either the
  `resource_metadata` parameter on `401` or a well-known URI; clients use the header when present, else try
  `/.well-known/oauth-protected-resource/{path}` (path insertion) then the root. PRM MUST list at least one
  `authorization_servers`. Servers SHOULD send `scope` in the challenge and SHOULD NOT put `offline_access` in the
  challenge or PRM `scopes_supported`. Clients MUST send `resource` (canonical server URI) in authorization **and**
  token requests; servers SHOULD accept uppercase scheme/host. AS metadata via RFC 8414 or OIDC discovery (clients
  must try both, RFC 8414 first). `403 insufficient_scope` with `scope` + `resource_metadata` for step-up.
  Sources: <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization>,
  <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery>.
- **Read in the 2026-07-28 client registration and security pages (P5-03, 2026-10-05):** clients use pre-registration,
  then CIMD when the AS metadata has `client_id_metadata_document_supported`, then DCR (`registration_endpoint`),
  then ask the user. CIMD documents MUST contain `client_id`, `client_name`, `redirect_uris`; the AS MUST check
  `client_id` equals the URL exactly, MUST validate redirect URIs against the document, SHOULD cache respecting HTTP
  cache headers, SHOULD consider SSRF; SHOULD warn for localhost-only redirect URIs and MUST display the redirect URI
  host. DCR is deprecated (kept for compatibility); clients MUST send `application_type` (`native` for loopback). Draft
  (`draft-ietf-oauth-client-id-metadata-document-00`): client id URL https with a path, no dot segments, fragment or
  userinfo (ports allowed, query discouraged); no `client_secret*` and no shared-secret auth methods; recommended max
  5 KB; MUST NOT cache errors or invalid documents; the AS MAY bound cache lifetimes, MAY restrict redirect URIs relative
  to the client id, SHOULD avoid private/loopback addresses, SHOULD show the client id host.
  Sources: <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration>,
  <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations>,
  <https://www.ietf.org/archive/id/draft-ietf-oauth-client-id-metadata-document-00.html>.
- Extensions framework: **MCP Apps** (interactive HTML UIs) and **Tasks** (long-running operations) ship as
  extensions. Logging and sampling were removed from core.
- **Tasks extension (read 2026-10-06, P7-13)**: identifier `io.modelcontextprotocol/tasks` (SEP-2663, repo
  `modelcontextprotocol/ext-tasks`, `specification/2026-07-28/tasks.md`). The client declares it per request in
  `_meta["io.modelcontextprotocol/clientCapabilities"].extensions`, the server in `server/discover` capabilities
  `extensions`. Server-directed: the server MAY answer a supported request (only `tools/call` today) with
  `CreateTaskResult` = `resultType: "task"` + `Task { taskId, status (working | input_required | completed | failed |
  cancelled), statusMessage?, createdAt, lastUpdatedAt (ISO), ttlMs (null = unlimited), pollIntervalMs? }`, and MUST
  NOT to a request without the capability; the task MUST be durably created before the response. `tasks/get` returns
  the task with `resultType: "complete"`, `result` (the original `CallToolResult`, `isError` results included) when
  `completed`, `error` (JSON-RPC error) when `failed`, `inputRequests` when `input_required`; `tasks/update`
  (`inputResponses`) and `tasks/cancel` (cooperative) answer an empty `resultType: "complete"`. No `tasks/list`.
  Errors: unknown or expired task `-32602`; client without the capability `-32021` (data `requiredCapabilities`). Over
  Streamable HTTP, `Mcp-Name` MUST be the `taskId`. Optional `notifications/tasks` via `subscriptions/listen`
  (`notifications.taskIds`). Security: ids MUST be unguessable (they may act as bearer tokens) and every task request
  MUST be authorised. The `@modelcontextprotocol/ext-tasks` npm package (0.2.x) is client-side (requester sessions,
  2025-11-25 receiver), with no server runtime.
- **Tasks and a server without the capability (P7-34)**: task creation is server-directed, so a client declaring the
  extension on a request does not oblige the server to return a task; a server that does not advertise it answers
  `tools/call` normally and `tasks/*` as unknown methods (`-32601`). `RB_TASKS=off` relies on exactly this.
- **SDK 2.2.0 and Tasks (verified locally, P7-13)**: the 2026-07-28 registry has no `tasks/*` methods (`-32601`, HTTP
  404); `McpServer` accepts `capabilities.extensions` and advertises it in `server/discover`; a `tools/call` handler's
  `resultType` passes the encoder untouched (`tools/call` is an extended-result method), but the output-schema check
  (`validateToolOutput`, private) fails a result without `structuredContent`, and the result check needs a `content`
  array. The handler sees the request envelope (client capabilities) as `ctx.mcpReq.envelope`; 2025-era requests
  have none.
- **Tasks over stateless HTTP, per-request capability (verified locally, P8-92, 2026-10-16)**: 2026-07-28 has no
  initialize-time capability exchange for the extension: the client declares it in each request's
  `_meta["io.modelcontextprotocol/clientCapabilities"].extensions`, which relic-bridge already reads per request, so tasks
  work statelessly (creation, `tasks/get`, `tasks/update`, `tasks/cancel`). `tasks/list` and `tasks/result` do not exist in
  the 2026-07-28 extension (they were 2025-11-25 experimental methods) and answer `-32601`. A 2025-era client that declares
  the extension in `initialize` cannot be served: nothing carries the capability afterwards, so `tasks/*` answers `-32021`
  and `tools/call` with `params.task` runs as a normal call. The handler factory's `McpRequestContext.era` (`legacy` |
  `modern`) tells which era a server instance will serve, so the extension is advertised to `modern` only.
- **`listChanged` in SDK 2.2.0 (verified locally, P8-92)**: `registerPrompt` / `registerResource` register
  `{ listChanged: <declared> ?? true }`, so a value passed in the `McpServer` constructor `capabilities` is kept. Declare
  `prompts` / `resources` there only when something is registered, or the capability would appear without handlers.
- **JSON-RPC errors from handlers (SDK 2.2.0, P8-92)**: a handler may throw `ProtocolError(code, message, data)`; the SDK
  sends it as the JSON-RPC error (so `-32602` with `data.code`). Any other thrown `Error` becomes `-32603`.
- **keyset() on an event type without events (P8-92)**: returns one row, `timestamp`, so a `count(*)` over the same window
  is needed to tell "no events" from "only a timestamp".
- Tool input schemas support full JSON Schema 2020-12.
- **SDK v2** (`@modelcontextprotocol/server`, 2.1.x) supports both protocol eras:
  - `createMcpHandler(factory, { legacy: 'stateless' })` builds a fresh server per request and serves both 2025-era
    and 2026-07-28 clients over Streamable HTTP
  - `serveStdio(() => buildServer())` does the same over stdio
  - 2026-07-28 output is opt-in, so dual-era serving must be configured explicitly
- **Verified (P0-07, local):** SDK 2.2.0's handler runs unchanged under Hono on Node and workerd, plus stdio, for both eras
  (see ADR-0005). Real clients (Claude Desktop, claude.ai, mobile, Cursor, VS Code) are still pending deployment approval (P5-06).
- **SDK 2.2.0 details used by P2-06** (read from the package source, 2026-10-03):
  - `createMcpHandler` serves `subscriptions/listen` itself: it acknowledges with the *honoured* subset of the requested
    filter, where `toolsListChanged` is honoured only if the server advertises `tools.listChanged: true`. With nothing
    honoured, it writes the ack plus the empty (graceful) listen result and closes the stream at once. `McpServer`
    advertises `listChanged: true` by default unless the constructor's `capabilities` already set it.
  - Modern-era requests must carry `Mcp-Method` (and `Mcp-Name` for named methods) matching the body, or the handler
    rejects them, so these headers are trustworthy for routing and rate-limit keys once the handler accepts the request.
    **Not for legacy (2025-era) requests** (verified in P2-12 from the 2.2.0 source and a probe): the classifier
    cross-checks the headers only for modern requests and notifications, so a legacy `tools/call` can carry any
    `Mcp-Method` / `Mcp-Name` values. Anything that keys on them (rate limiting, audit) must read the body instead.
  - The 2025-era stateless path still accepts **JSON-RPC batches** (an array body; batching was removed from MCP in
    2025-06-18) and runs every call in it within one HTTP request (P2-12 probe: three `tools/call` in one POST, three
    NerdGraph calls). relic-bridge refuses batches before the handler.
  - 2025-era (stateless) `tools/call` answers with an SSE response whose headers arrive before the tool finishes; a
    request deadline must bound the body, not only the time to headers.
  - `maxRequestBodySize` (default 4 MiB) bounds bodies read by the handler, checking `Content-Length` first;
    `validateHostHeader` / `validateOriginHeader` are port-agnostic hostname allowlists (missing `Origin` passes, `null`
    is refused).
  - `@hono/node-server` 2.1.3 builds the request URL from the `Host` header; a `Request` built in-process carries no
    `Host` header (it is a forbidden header for `fetch`), so the app falls back to the URL's host.

## 5. Cloudflare OAuth tooling

Sources: <https://github.com/cloudflare/workers-oauth-provider>, issues #264, #333, #355

- `@cloudflare/workers-oauth-provider` implements the authorization-server side: client registration (DCR), token
  issuance and validation, and wrapping API handlers. Tokens and grants are stored in KV.
- CIMD is supported for public clients (`token_endpoint_auth_method: "none"`); `private_key_jwt` is not yet.
- **Verified (P0-08, local):** v1.2.1 natively supports per-path PRM, `resource_metadata` hints, single-audience tokens,
  DCR, CIMD, PKCE S256, `iss`, refresh rotation and revocation, and runs on Node unmodified with a SQLite KV adapter. See ADR-0009.
  Claude hosted apps redirect to `https://claude.ai/api/mcp/auth_callback`; Claude Code uses loopback redirects. Claude
  picks CIMD when metadata advertises it with `none` auth. Real-client run pending (`spikes/oauth/deploy-and-test.md`).
- **Read in the 1.2.1 source (P5-01, 2026-10-05):**
  - The code exchange is read-check-write on the grant record (`authCodeWrappedKey` deleted after use), not atomic: two
    concurrent redemptions can both pass on a store without atomic take (Workers KV). relic-bridge adds a single-use
    marker consumed with `kv.take` (ADR-0011).
  - A replay detected by the provider (`authCodeWrappedKey` gone) revokes the grant; `authCodeId` (SHA-256 of the code)
    stays on the grant after the exchange.
  - Access tokens, refresh tokens and codes are all `userId:grantId:secret` (grant id 16, secret 32 characters of
    `[A-Za-z0-9_-]`); validation is one KV read of `token:{userId}:{grantId}:{sha256(token)}` plus an `expiresAt` check
    against `Date.now()`. `audienceMatches` allows path-prefix matches; `validateToken(resource, …)` itself requires the
    exact registered resource.
  - Authorization-server metadata includes `protected_resources` (every declared resource) when resources are
    declared: relic-bridge strips it (project slugs are not public, T19).
  - The token endpoint accepts only `application/x-www-form-urlencoded` (media type compared after `split(';')`).
  - PKCE: the provider requires it only for public clients (`token_endpoint_auth_method: none`) and accepts
    `S256` only (`code_challenge_methods_supported: ["S256"]`); relic-bridge requires S256 for every client.
  - The module prints a `console.warn` at import time when `global_fetch_strictly_public` is off (CIMD disabled), so it
    is imported lazily. `parseAuthRequest()` checks the request URL against the issuer's authorize endpoint, so the
    request is re-addressed to the issuer origin first (works behind a TLS-terminating proxy).
  - `completeAuthorization()` revokes the user's earlier grants for the same client and resource by default.
  - (P8-71, checked 2026-10-15) Props encryption: `encryptProps` generates a fresh AES-256-GCM key for every encryption
    and uses an all-zero 96-bit IV (safe only because no key encrypts twice); the key is wrapped with AES-KW under
    HMAC-SHA-256(constant library key, token string) next to each token or code record (`wrapKeyWithToken`), so a
    store copy that holds only `SHA-256(token)` can't unwrap it. Random strings: `generateRandomString` maps
    `getRandomValues` bytes onto a 64-symbol alphabet (`% 64`, uniform). Client secrets are stored as SHA-256 hex.
  - Token endpoint `resource` is optional in the provider: omitted → the grant's resource; given → it must match the
    grant's (`invalid_target`). The provider folds scheme/host case when matching resources and returns the configured
    (canonical) resource from `parseAuthRequest`. relic-bridge requires `resource` on code and refresh grants (P5-02).
  - (P5-03) CIMD in the provider: enabled only with `Cloudflare.compatibilityFlags.global_fetch_strictly_public`;
    fetches with the global `fetch` without `redirect` (redirects followed), 10 s, 5 KiB, caches in the Cache API
    (`caches`, skipped on Node) for the document's `max-age` capped at 7 days; with CIMD off it reads a URL client id
    from KV like any stored client (`client:<url>`), which relic-bridge uses to hand it validated documents (ADR-0012).
    Grant replacement for URL client ids is keyed by redirect URI as well (any flag). DCR: `client_id` is 16 random
    characters; listed redirect URIs may use private-use schemes as long as one is https or loopback http;
    `clientRegistrationTTL` (default 90 days) expires registrations, renewed at half-life after a successful token
    response; `clientRegistrationCallback` can refuse a registration. Confidential DCR clients are accepted
    (`client_secret_basic` / `_post`).
  - The provider's own PRM handler and `OAuthResourceServer` challenge (`resource_metadata`, `insufficient_scope`)
    exist but are bound to declared resources; relic-bridge builds PRM and the challenge itself from the path, so no
    project list is needed per request and unknown slugs answer like known ones.
- Originally to verify (P0-08):
  1. whether the library can run on Node with a KV-compatible adapter backed by SQLite (otherwise use a Node-native
     authorization server such as `oidc-provider`, behind the same interface)
  2. per-slug resources: a token for `/p/a/mcp` must be rejected at `/p/b/mcp`
  3. path-based Protected Resource Metadata (`/.well-known/oauth-protected-resource/p/{slug}/mcp`)

## 6. New Relic endpoints

- US: `https://api.newrelic.com/graphql`
- EU: `https://api.eu.newrelic.com/graphql`
- **JP: `https://api.jp.newrelic.com/graphql`** (documented; found in P0-09)
- FedRAMP: **no NerdGraph endpoint documented** (the FedRAMP page lists only ingest endpoints), so it isn't supported unless a user confirms one.
- Async NRQL is documented together with Data Plus (10-minute max duration). Whether it works on Original Data accounts
  is still to be measured live (P0-09). `auto` mode must fall back to sync with the maximum timeout.
- `aiIssues` requires the header `nerd-graph-unsafe-experimental-opt-in: AiIssues` (per docs). Treat it as an unstable API and
  send the header only for those documents.
- Errors Inbox (`errorsInbox.errorGroups`) has no public NerdGraph tutorial, so its shape comes from introspection (P0-09 probe).
- Entity search: single-quoted strings, max 200 per page with `nextCursor`. **Measured (P0-09): `\'` escapes a quote**
  (`name = 'it\'s'` is valid; `''` and unbalanced quotes → `INVALID_INPUT`). Rule: backslash-escape `\` and `'`.
- Entity schema (introspected, P0-09): `Entity.relatedEntities(cursor, filter: EntityRelationshipEdgeFilter { direction:
  INBOUND|OUTBOUND|BOTH, entityDomainTypes { include, exclude: [DomainTypeInput { domain, type }] }, relationshipTypes },
  limit)` → `results: [EntityRelationshipEdge { type, source/target: EntityRelationshipVertex { guid accountId entity } }]`;
  `EntitySearch.types { domain type entityType count }`; `EntitySearchOptions { limit, tagFilter, caseSensitiveTagMatching }`.
  GUIDs are base64 of `accountId|DOMAIN|TYPE|domainId`. Not yet verified live: `accountId IN (…)` in a search filter,
  `options.limit` semantics (P1-08 pending decision).
- Relationships (live test run 2026-10-12, P8-18): the `entityDomainTypes` include filter of `relatedEntities` returned no
  hosts although the unfiltered call listed them, so the server no longer sends it; it filters on each neighbour's own
  `entity { domain type }` and pages up to 5 times. The type segment of an infra host GUID is `NA` (not `HOST`), so never
  match or report a kind from the GUID alone (`decode_entity_guid` infers HOST for INFRA/NA). A service's neighbours include
  non-dependencies (EXT/KEY_TRANSACTION, EXT/SERVICE_LEVEL, AIOPS/*, NR1/WORKLOAD, VIZ/*) and can include the entity itself.
- `aiIssues` worked **with and without** the opt-in header (P0-09). Send it anyway, as documented.
- `Actor.accounts(scope: RegionScope)`: account listing takes a region scope. Pass it explicitly when validating keys.
- `embeddedChartUrl` creates a **shareable public chart URL**, and **selecting `staticChartUrl` generates a token-signed public
  snapshot image URL** (observed in P0-09). Neither is ever selected by default (privacy, THREAT_MODEL T26).
- Full docs-verified table: `spikes/nerdgraph/RESULTS.md` §A.
- Auth header: `API-Key: NRAK-…` (User key). License and ingest keys are rejected by design.
- Useful queries:
  - `actor.user` / `actor.accounts`: validate a key and list the accounts it can reach
  - `actor.account(id).nrql(query, timeout, async)` and cross-account `actor.nrql(accounts: […])`
  - `actor.entitySearch(query: "…")`, `actor.entity(guid)`, `relatedEntities`
  - `entity.goldenMetrics { metrics { title query } }`: returns NRQL to run
  - `account.aiIssues`, `account.alerts.policiesSearch` / `nrqlConditionsSearch`, `actor.errorsInbox`
- Alerts (P6-01, from the P0-09 introspection): `AlertsAccountStitchedFields.policiesSearch(cursor, searchCriteria:
  AlertsPoliciesSearchCriteriaInput { ids, name, nameLike })` → `{ nextCursor totalCount policies { id name accountId
  incidentPreference entityGuid } }` (live-verified, sanitized fixture `alerts_policies.json`). `nrqlConditionsSearch(cursor,
  searchCriteria { name, nameLike, policyId: ID, query, queryLike, termsOperator })` → `nrqlConditions` of the interface
  `AlertsNrqlCondition` (id, name, policyId, entityGuid, enabled, type STATIC|BASELINE|OUTLIER, description, runbookUrl,
  `nrql { query dataAccountId }`, `terms { priority operator threshold thresholdDuration thresholdOccurrences }`, `signal`,
  `violationTimeLimitSeconds`). **Introspected only, not yet live-verified:** `nrqlConditionsSearch` results, `queryLike`
  semantics, and the page size of both searches (no `limit` argument exists; NerdGraph chooses).
- AI issues (P6-02, P0-09 introspection + the `ai_issues_experimental_header` probe, which returned empty lists):
  `account.aiIssues.issues(cursor, filter: AiIssuesFilterIssues { states, priority, entityGuids, policyIds, isAcknowledged,
  contains, ... }, timeWindow: TimeWindowInput { startTime, endTime } epoch ms)` → `{ nextCursor issues { issueId title[]
  state priority createdAt ... accountIds[] entityGuids[] entityNames[] policyName[] ... } }`; `incidents(...)` with
  `AiIssuesFilterIncidents { states, priority, entityGuids, entityTypes, ids }` (no text filter). Issue states: CREATED,
  ACTIVATED, DEACTIVATED, CLOSED; incident states: CREATED, CLOSED; priority: CRITICAL, HIGH, MEDIUM, LOW. `AiIssuesIssue`
  lists (`title`, `entityGuids`, ...) are arrays; on `AiIssuesIIncident` introspection shows `accountIds`, `entityGuids`,
  `entityNames`, `entityTypes` as plain scalars, so the tool accepts both a list and a comma-separated string.
  **Not live-verified with rows:** the real shape of those incident fields, the meaning of `timeWindow` (creation vs update
  time), and the page size (no `limit` argument).

## 6b. npm publishing (P1-15)

- Errors Inbox (P6-03, P0-09 introspection + the `errors_inbox` probe, which returned an empty list): `actor.errorsInbox.
  errorGroups(cursor, entityGuids: [EntityGuid!], filter: ErrorsInboxErrorGroupSearchFilterInput { accountIds, ids, states
  UNRESOLVED|RESOLVED|IGNORED, isAssigned, assignment, applicationVersions }, query: String, sortBy: [{ field:
  OCCURRENCES|LAST_OCCURRENCE_IN_WINDOW|FIRST_SEEN, direction: DESC }], timeWindow)` → `{ nextCursor totalCount results {
  id name message state issueType source isCustom entityGuid firstSeenAt lastSeenAt regressedAt eventsQuery url occurrences {
  totalCount expectedCount firstSeenAt lastSeenAt } } }`. **Introspected only, not yet live-verified:** row shapes with real
  groups, what `query` matches, whether `occurrences` honours `timeWindow`, and page size (no `limit`). `direction` has only
  `DESC`. `assignment.email` is PII and not selected.
- Change tracking (P6-04, P0-09 introspection only, no live probe; not verified against a real account):
  `actor.changeTracking.changeTrackingSearch(filter: { accountIds: [Int!], limit, query, timeWindow { startTime endTime } })` →
  `{ changeEvents: [ChangeTrackingEvent] }` (interface: changeTrackingId, category, type, categoryAndType, timestamp,
  description, shortDescription, user, groupId, entity: EntityOutline; `ChangeTrackingDeploymentEvent` adds version, commit,
  changelog, deepLink; `ChangeTrackingFeatureFlagEvent` adds featureFlagId). Per entity: `entity(guid).deploymentSearch(filter:
  ChangeTrackingSearchFilter { limit, query, timeWindow })` → `{ results: [ChangeTrackingDeployment { deploymentId
  deploymentType version commit changelog deepLink description user groupId entityGuid timestamp }] }`. Neither has a cursor;
  the `limit` maximum and the syntax of `query` are unknown (`query` is not used).
  **Live test run (2026-10-12, BUG-09):** account-wide `changeTrackingSearch` returned no events for an account whose
  APM applications had deployments in the same window (`entity(guid).deploymentSearch` returned them, `FROM Deployment`
  was empty), and returned `type: null` on events: deployments recorded through the APM deployment API are not in the
  account feed. `list_change_events` in account scope therefore also enumerates APM applications (`entitySearch`, first
  50) and reads `actor.entities(guids: [..25]).deploymentSearch` per batch, deduping against the feed and filling `type`
  from `categoryAndType`/`category`. Applications beyond 50 are reported in `notes`. **Unverified:** that `Transaction` carries
  `entityGuid` for every APM agent, and the result shape of `percentile(duration, 95) AS p95Duration` (read as a number or the
  first numeric member of an object).
- APM transactions (P6-05, NRQL over `Transaction`, not verified against a real account): per-application filter
  `WHERE entityGuid = '<guid>'`, per-transaction `FACET name`, failures `error IS true`, `transactionType` `'Web'` or `'Other'`
  (background), durations in seconds. `percentile(duration, 50)`, `(…, 95)` and `(…, 99)` are selected separately with aliases and
  read as a number or the first numeric member of an object. **Unverified:** facet rows carrying the facet value in `facet`
  (an array when several facets), and `LIKE` being case-insensitive (the tool's description says so; check live).
- **Verified (live test run 2026-10-12, P8-16):** NRDB rejects `FACET … ORDER BY <aggregate>`; a faceted query ranks and
  LIMITs its groups by the first selected aggregate, descending. `list_top_transactions` therefore puts the ranking aggregate
  first in SELECT and uses no ORDER BY (a unit test forbids ORDER BY after FACET in generated queries). `ORDER BY timestamp`
  is only used on non-faceted raw-event queries.
- **Learned (0.8.0 verification run, 2026-10-13, P8-42, NEW-03):** NRQL has no `HAVING`, and a faceted page is ranked by its
  first aggregate, so `sort_by: slowest` is dominated by one-request transactions. `list_top_transactions` reads a wider page
  (500 facets, capped by the connection `maxLimit`) and drops rows under `min_requests` (default 10) client-side; a full facet
  page still reports `truncated`. Seasonal baselines (NEW-06): the automatic control is `same_window_7d_ago` for a window of
  24 h or more or one crossing a UTC weekend boundary, only when `maxWindowDays` covers the lookback (24 h compared with the
  previous 24 h needs 9 days); otherwise 1 day, and the reason states the `maxWindowDays` a weekly control needs.
- Logs (P6-06, NRQL over `Log`, not verified against a real account): the entity filter is the `entity.guid` attribute
  (sent backtick-quoted), the text is `message`, the severity `level`, newest first with `ORDER BY timestamp DESC`; `level`
  values vary by forwarder (`ERROR`, `error`, `Error`, `WARNING`...), so the level filter matches a fixed list of case
  variants (NRQL string equality is case-sensitive). Time series use `TIMESERIES <n> seconds` and rows carry
  `beginTimeSeconds` / `endTimeSeconds`; level counts use `FACET level`. **Unverified:** `entity.guid` being set on every
  log source, the exact `level` spellings, `LIKE` case sensitivity (the tool says "case as typed"), `TIMESERIES` in seconds
  being accepted, and the 2000-row LIMIT ceiling for non-aggregate queries (the tool samples 1000).
- JVM and Kafka (P6-07, not verified against a real account): Java agent timeslices are read from `Metric` with
  `average/max/sum/count(newrelic.timeslice.value)` faceted by `metricTimesliceName` and filtered by `entity.guid` and name prefixes
  (`Threads/SummaryState/<STATE>/Count`, `JmxBuiltIn/Threads/`, `CPU/`, `Memory/`, `GC/`, `JmxBuiltIn/GC/`, `Memory/Heap/`). Kafka uses the
  `nri-kafka` event types: `KafkaOffsetSample` (`consumer.lag`, `consumerGroup`, `topic`, `partition`), `KafkaTopicSample`
  (`topic.bytesInPerSec`, `topic.bytesOutPerSec`, `topic.messagesInPerSec`), `KafkaBrokerSample` (`broker.bytesInPerSecond`,
  `broker.bytesOutPerSecond`, `broker.messagesInPerSecond`, facet `entityName`), cluster filter `clusterName`. **Unverified:** every
  name above (a wrong one yields null aggregates, which the tools report as "no data"), timeslice units, `entity.guid` on `Metric`, and
  Kafka via OpenTelemetry or cloud integrations (MSK/Confluent), which use other event/metric names and are not read.
- Synthetic monitors (P6-08, not verified against a real account): monitors come from `entitySearch` with `domain = 'SYNTH' AND
  type = 'MONITOR'` and the inline fragment `... on SyntheticMonitorEntityOutline { monitorId monitorType monitoredUrl period monitorSummary { status } }`
  (`monitorType` SIMPLE/BROWSER/SCRIPT_API/SCRIPT_BROWSER/STEP_MONITOR, `monitorSummary.status` ENABLED/MUTED/DISABLED, `period` in minutes).
  **Corrected (live test run 2026-10-12, BUG-02):** NerdGraph rejects a bare `status` on `SyntheticMonitorEntityOutline` (`Cannot query
  field "status" on type "SyntheticMonitorEntityOutline"`, suggestion `tags`); the status lives under `monitorSummary { status }`. The repo
  holds no committed schema snapshot, so this is guarded by a document test and the live suite (`pnpm test:live`). Results
  are read from `SyntheticCheck` (`entityGuid`, `location`, `result` = SUCCESS/FAILED, `duration` in ms, `error` for failures,
  `timestamp`) faceted by `entityGuid, location`. `monitorType`/`status` are filtered client-side because their entity-search field
  names are not confirmed. **Unverified:** every field above, `entityGuid` on `SyntheticCheck`, `error` holding the failure message,
  and the units of `period`. The monitor script, secure credentials and headers are deliberately never selected.
- Dashboards (P6-09, not verified against a real account): dashboards are entities `domain = 'VIZ' AND type = 'DASHBOARD'`
  (`... on DashboardEntityOutline { permissions }` in search). The detail is `... on DashboardEntity { description permissions pages
  { guid name description widgets { id title visualization { id } rawConfiguration } } }`. `rawConfiguration` is a JSON scalar; the
  tools read `nrqlQueries[].{accountId, accountIds, query}` (multi-account widgets carry an `accountIds` array; every account named
  must be allowed, phase 6 review) and, for markdown widgets, `text`. **Unverified:** every name above and the shape of
  `rawConfiguration` per visualization (billboard, table, line, markdown, and visualizations with other query keys give no NRQL).
  Widget NRQL is never executed by the tools; `permissions` is PRIVATE / PUBLIC_READ_ONLY / PUBLIC_READ_WRITE.
- Composite reports (P6-10, not verified against a real account): the issue is looked up with `aiIssues.issues(filter: { ids })`
  (`ids` is a field of `AiIssuesFilterIssues` in the P0-09 introspection; whether `timeWindow` must still cover the issue is
  unverified, so the lookup sends a lookback window, default 7 days). User-impact signals read `PageView`/`JavaScriptError`
  (`entityGuid`, `duration` in seconds, `session`) and `MobileSession`/`MobileCrash` (`entityGuid`, `uuid` as the device/user id)
  with multi-event `FROM a, b` and `filter(..., WHERE eventType() = '…')`, faceted by `entityGuid`. **Unverified:** `entityGuid` on
  browser and mobile events (the PageView data dictionary page did not list it when checked on 2026-10-05; New Relic adds it to
  agent events, but if it is missing every front end reads "no data"), `uuid` as a user proxy, and the related-entity types used to
  find front ends (`BROWSER/APPLICATION`, `MOBILE/APPLICATION`, `SYNTH/MONITOR`). Impact flags use fixed thresholds: rates 1.5x the
  window before with at least 10 JS errors / 5 crashes, load time 1.25x, volume drop below 0.75x with at least 30 before.
  Live test run (2026-10-12): a browser app can have `JavaScriptError` events without a usable `session` attribute, so
  `uniqueCount(session)` reads 0; the report now shows `sessionsWithErrors: null` plus a note when errors exist but the count is 0.
  Front end names come from `latest(appName)` of the events when the issue or lookup gave none. A 17% rise in JS errors is below the
  1.5x rate threshold, so no `js_errors_up` flag is intended. Errors Inbox groups can have a null group-level `lastSeenAt` while
  `occurrences.lastSeenAt` is set; `trace_error` checks `Span` / `TransactionError.traceId` counts to tell missing span data from no match. Live test run (2026-10-12, BUG-12): an account can have thousands of `TransactionError` events with `traceId` and zero `Span` events (agent stamps ids, sends no spans), so `Span = 0` alone means traces cannot be followed.
  `aiIssues` incident `title` is a JSON-encoded string list.
- Investigation tools (P6-16, not verified against a real account): `trace_error` reads `Span` (`trace.id`, `id`, `parent.id`,
  `name`, `entity.name`, `duration.ms`, `error.class`, `error.message`, `category`), `TransactionError` (`traceId`,
  `error.group.guid`, `entityGuid`, `request.uri`, `request.method`, `httpResponseCode`, `transactionName`, `appName`) and `Log`
  (`trace.id`). **Unverified:** `error.group.guid` on `TransactionError` as the link from an Errors Inbox group id, and
  `nr.syntheticsMonitorId` as the marker of synthetic traffic on `TransactionError` (if either is wrong the group lookup finds
  nothing and says so; `trace_id` still works). Spans are sampled: a missing trace is reported as `spans_missing`, not an error.
  `dependency_health` signal thresholds are fixed (25% change between the two halves of the window, as in P1-09 trends).
- **Trusted publishing** (OIDC from GitHub Actions, no long-lived npm token) needs npm CLI ≥ 11.5.1 and Node ≥ 22.14
  (Node 24 bundles npm 11), job permission `id-token: write`, and a GitHub-hosted runner. Each package has at most one
  trusted publisher (workflow file + optional environment); `npm trust github <pkg> --file release.yml --env release`
  configures it from the CLI. npm's own example disables the package-manager cache in release jobs
  (`package-manager-cache: false`). Source: docs.npmjs.com/trusted-publishers, /generating-provenance-statements.
- `npm publish --provenance --access public` on a tarball packed by `pnpm pack` (pnpm resolves `workspace:` ranges
  and adds the root `LICENSE`; it does not add `NOTICE` or `README.md`, so `apps/cli` carries copies, checked against
  the root by `scripts/check-package.ts`). `pnpm pack` tarballs have fixed mtimes (1985-10-26), so they are
  reproducible for a given build.
- `@changesets/cli` 3.1 (`@changesets/format` 0.1.3, 2026-12) formats the changesets and changelogs it writes with an
  auto-detected formatter. It finds Biome through `biome.json`, then runs `pnpm exec @biomejs/biome format …`, which
  pnpm refuses (`Command "@biomejs/biome" not found`: the binary is `biome`), so `changeset version` and the release
  workflow's Version PR job fail. `.changeset/config.json` sets `"format": false` (the 3.0 behaviour; Biome does not
  format Markdown anyway). Drop it once `@changesets/format` runs the binary name.
- `pnpm sbom --sbom-format cyclonedx` (pnpm 12) writes a CycloneDX 1.7 SBOM per workspace package.
- `actions/attest` v4 (successor of `attest-build-provenance`) needs `id-token: write`, `attestations: write` and
  `artifact-metadata: write`; in **private** repositories attestations need GitHub Enterprise, so release from a public
  repo.
- **npm staged publishing** (verified 2026-10-09 against the official docs and `npm help stage` / `npm trust github
  --help` of npm 11.16; sources: docs.npmjs.com/staged-publishing, /cli/v11/commands/npm-stage,
  /cli/v11/commands/npm-trust, /trusted-publishers):
  - Needs npm CLI >= 11.15.0 and Node >= 22.14. `npm stage publish [<package-spec>]` places the version in the
    registry in a non-public state; it never asks for 2FA and accepts `--tag`, `--access`, `--provenance`, `--dry-run`.
    `--ignore-scripts` is a global npm config flag and is accepted (checked with `--dry-run` on a tarball). A relative
    tarball path like `a/b.tgz` is parsed as a git shorthand: pass an absolute path or `./a/b.tgz`.
  - Approval: `npm stage approve <stage-id>` (2FA) or the **Staged Packages** tab on npmjs.com (**Approve**).
    `npm stage list|view|download` need no 2FA, `npm stage reject` needs 2FA. **The `npm stage` subcommands cannot use
    OIDC tokens** ("proof of presence"), so CI can neither list, approve nor reject, and cannot detect staged state.
  - Staged and published versions share one semver unique index: a version that is staged cannot be published or
    staged again. A stage can sit next to normal publishes and several versions can be staged. The tag is fixed when
    staging (reject and re-stage to change it). `private: true` is refused as with `npm publish`.
  - The package must already exist (the name is owned: 0.0.0 placeholder). Staging a package that does not exist
    creates a public `0.0.0-stage` placeholder.
  - Trusted publisher: each configuration has "Allowed actions"; `npm stage publish` is always allowed and
    `npm publish` is optional. CLI: `npm trust github <pkg> --file release.yml --env release --repo <owner/repo>
    --allow-stage-publish` (`--allow-publish` is the other flag; at least one is required). OIDC tokens can run only
    `npm stage publish` and `npm publish`. The docs say configurations created after 2026-09-03 default to allowing
    stage publish.
  - **Not documented** (so the workflow does not rely on it): the stage-id format, expiry of a staged version, the exact
    error text of staging a version twice. The release job therefore matches a conflict error loosely
    (`E409`, `already staged`, `cannot publish over`, ...) and treats it as "already staged, awaiting approval";
    any other failure fails the job. Verify the real wording on the first release and tighten
    `release.yml` and its test (docs/dev/releasing.md).
- The name `relic-bridge` is owned by the maintainer (0.0.0 placeholder, 2026-10-03; P0-01).

## 7. Existing community projects (prior art)

[cloudbring/newrelic-mcp](https://github.com/cloudbring/newrelic-mcp),
[alanhoff/newrelic-mcp](https://github.com/alanhoff/newrelic-mcp),
[ulucaydin/mcp-server-newrelic](https://github.com/ulucaydin/mcp-server-newrelic),
[thrashy/mcp-newrelic](https://github.com/thrashy/mcp-newrelic),
[piekstra/newrelic-mcp-server](https://github.com/piekstra/newrelic-mcp-server),
[adjohn/newrelic-mcp-app](https://github.com/adjohn/newrelic-mcp-app),
[xelber/newrelic-mcp](https://github.com/xelber/newrelic-mcp).

These are all single-user, local, one key from an environment variable. relic-bridge's differentiators: multiple projects
and credentials, a hosted Worker *or* local deployment, an access model with per-tool grants, OAuth for mobile/web
clients, an admin panel, an audit log, and security as a documented feature. Task **P0-11** reviews their tool designs
and known issues before Phase 1.

## 8. Drizzle ORM and drizzle-kit (P2-01, checked 2026-10-03)

- npm `latest`: `drizzle-orm` 0.45.3 and `drizzle-kit` 0.31.11 (both 2026-09-21). The 1.0 line is still a release
  candidate (`rc` tag 1.0.0-rc.4, nightly `rc5` builds); 1.0 adds a `node:sqlite` driver and changes the migration
  folder layout (no `_journal.json`). We pin the stable 0.x line.
- `sqliteTable(name, columns, (t) => [index(), uniqueIndex(), check()])` is the current extra-config form; `check()`
  renders as table-qualified `CHECK("table"."col" …)`, which SQLite accepts (verified with `node:sqlite`).
- `drizzle-kit generate` writes `migrations/NNNN_tag.sql` with `--> statement-breakpoint` separators plus
  `meta/_journal.json` and snapshots. D1 runs the same SQL.
- `drizzle-kit` 0.31 still depends on the deprecated `@esbuild-kit/*` loader, which pulls esbuild 0.18
  (GHSA-67mh-4wv8-2f99, dev-server only). Overridden to esbuild 0.25.12 in `pnpm-workspace.yaml`; generation works.
- Dev-tooling audit advisories (P8-10, 2026-10-09): `miniflare` (via `wrangler` and `@cloudflare/vitest-plugin`) pins `sharp`
  exactly, and no miniflare release that was past `minimumReleaseAge` pinned the patched `sharp` 0.35.5
  (GHSA-wq5f-xc86-pv6w, librsvg), so `pnpm-workspace.yaml` overrides `sharp` to 0.35.5 (wrangler stays on 4.144.0; drop the
  override once a released miniflare pins >= 0.35.5). `shell-quote` (via `@changesets/cli`) and `source-map-js` (via
  vite/postcss/jsdom) are overridden the same way. `pnpm audit` has no ignore list in this repo. Reachability: `sharp`
  is a dependency of `miniflare` only; `pnpm --filter relic-bridge --prod deploy` contains no `sharp`, and the Worker
  bundle (`wrangler deploy --dry-run`) and CLI bundle contain neither `sharp` nor `miniflare`, so it exists only in dev
  and CI installs.
- Same approach on 2026-10-28: `undici` overridden to 7.30.1 (miniflare) and 8.12.2 (docs site: astro > unifont) for
  GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx, GHSA-qrxm-fqhp-jwvm and four moderate advisories, and
  the transitive `zod` 4.6.5 (`@anthropic-ai/sdk`, `@cloudflare/vitest-plugin`) to 4.6.7 (GHSA-mrhx-c7xc-m3w5). No
  shipped artifact contains `undici`; the shipped packages already pinned `zod` 4.6.7.
  Removed 2026-12-08: miniflare (wrangler 4.171.0) resolves undici 7.30.2 and the docs site 8.14.1 on their own, so
  neither range selector matched anything any more (Renovate PR #392 had also pointed the 7.x selector at 8.14.1).
- Same approach on 2026-12-07: `ws` overridden to 8.23.1 (miniflare via `wrangler` 4.166.0 and
  `@cloudflare/vitest-plugin` 1.9.0 pins 8.21.0; GHSA-37g9-w4hg-h9qr, high) until wrangler 4.171.0 lands (#381; the
  override was removed once miniflare pinned 8.23.1 itself), and the
  lockfile's `cross-spawn` refreshed from 7.0.6 to 7.1.2 (GHSA-ghv9-86vm-4v8m critical, GHSA-m6qr-m48x-3xhh and
  GHSA-w3gc-668g-rf8f high; all Windows command or argument injection). `cross-spawn` comes from
  `@modelcontextprotocol/client` (`^7.0.5`), which is a dev dependency of the CLI, core and Worker, so no override is
  needed and neither package is in a shipped artifact.
- Sources: npm registry metadata; orm.drizzle.team docs (SQLite column types, indexes & constraints).

## 9. WebCrypto AES-GCM and HKDF (P2-03, checked 2026-10-03)

- `crypto.subtle` AES-GCM: `encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 })` returns
  `ciphertext || tag` in one buffer; `decrypt` takes the same layout and rejects with `OperationError` on any
  authentication failure (no partial plaintext). Same API and behaviour on Node 24 and Workers.
- A 96-bit IV is the recommended size (NIST SP 800-38D §8.2); with random IVs the limit is 2^32 encryptions per key,
  far above the number of stored NR keys (each write and rotation is one encryption).
- HKDF: import the master key as `'HKDF'` (non-extractable, `deriveKey`/`deriveBits` only); `deriveKey` straight into
  a non-extractable AES-GCM key; `deriveBits(…, 256)` for the key check value. Different `info` labels give
  independent outputs (RFC 5869).
- `Uint8Array.fromBase64` is not in Node 24 (only newer releases), so base64 uses `atob`/`btoa`.
- Under `@types/node`, `CryptoKey` is a value, not a global type; use
  `Awaited<ReturnType<typeof crypto.subtle.importKey>>` in code type-checked under both libs.
- Known answers: NIST GCM test cases 13, 14, 16 (McGrew & Viega, *The Galois/Counter Mode of Operation*); our own
  format vectors were cross-checked with OpenSSL through `node:crypto` (`hkdfSync`, `aes-256-gcm`).
- Sources: W3C Web Cryptography API; MDN SubtleCrypto (encrypt, deriveKey, deriveBits); NIST SP 800-38D; RFC 5869.

## 10. `@hono/zod-openapi` (P2-09, checked 2026-10-03)

- `@hono/zod-openapi` 1.6.3 (npm `latest`, 2026-09-04) peers on `zod ^4` and `hono >=4.10`; it wraps
  `@hono/zod-validator` 0.9 and `@asteasolutions/zod-to-openapi` 9.1 (all MIT). `import { z } from '@hono/zod-openapi'`
  adds `.openapi()` to zod 4 schemas; `getOpenAPI31Document()` emits OpenAPI 3.1 (`type: ['string', 'null']` for
  nullable fields). Web-standard: runs on Node and Workers.
- Validation failures go to the app's `defaultHook` (or a per-route hook); throwing from it reaches `onError`. Malformed
  JSON is Hono's own `HTTPException(400)`; a JSON body whose `Content-Type` isn't JSON is not validated as JSON, so the
  admin API checks the content type itself (`415`).
- Query parameters reach the validator as strings (arrays when repeated); `z.coerce.number()` turns `limit=` into `0`.
- A sub-app's `onError` applies to its routes when mounted with `app.route()`; the parent's `notFound` applies to
  unmatched paths, so the admin API ends with its own catch-all for its error shape.
- With `isolatedDeclarations` (tsdown's fast DTS path) every exported value needs an explicit type, so the zod schemas
  are not re-exported from the package entry; only constants and functions with declared types are.
- Sources: package README and type definitions in `node_modules/@hono/zod-openapi`; Hono docs (validation, `route()`).

## Docker image facts (P2-11, verified 2026-10-03)

- `gcr.io/distroless/nodejs24-debian13:nonroot` (uid 65532) ships Node 24 at `/nodejs/bin/node` with `node:sqlite`; no shell,
  so the `HEALTHCHECK` is a Node one-liner. `node:24-trixie-slim` provides corepack for the pnpm version in `packageManager`.
- P8-124 (2026-12-07): the image moved to Node 26 (LTS): `node:26-trixie-slim` and `gcr.io/distroless/nodejs26-debian13:nonroot`,
  same `/nodejs/bin/node` path and uid. Node 25 and later no longer bundle corepack (`corepack enable` exits 127 in
  `node:26-trixie-slim`; seen in Renovate PR #393), so the build stage fetches the `corepack@0.36.0` tarball
  pinned by sha256 (`ADD --checksum`) and runs `dist/corepack.js enable`; engines `>=26.0.0` supported, no dependencies.
  Scorecard's Pinned-Dependencies check flags any `npm install` except `npm ci` or a git URL at a commit, so
  `npm install --global corepack@0.36.0` (first version of P8-124) raised code scanning alert #35. The npm package keeps `engines.node >=24.11.0`; `@types/node` stays on 24 so typings
  never offer an API the oldest supported Node lacks.
- The production dependencies of `relic-bridge` are pure JavaScript, so the build stage runs on the builder's
  architecture (`FROM --platform=$BUILDPLATFORM`) and the arm64 image needs no QEMU.
- `pnpm deploy --legacy` (no `inject-workspace-packages`) produces the production tree; the workspace packages are bundled
  into `dist/index.mjs`, so only 6 third-party packages are copied into the image.
- Events created with `GITHUB_TOKEN` (the GitHub Release made by `release.yml`) do not start other workflows, so the
  image workflow listens to `workflow_run` of `Release` and re-checks that `v<version>` is a published release at that
  commit.
- Ubuntu runners include Skopeo 1.13 and Docker Buildx; `skopeo copy --all --preserve-digests` pushes a multi-arch OCI
  archive without changing its digest, which lets the build job (no credentials) and the publish job (no project code)
  be separate.
- Docker/Compose bind-mounted and file-based secrets keep the host owner and mode (`uid`/`mode` are Swarm-only);
  Kubernetes secret volumes are root-owned and become group-readable with `fsGroup`.
- A loopback `Host` is refused by the server unless listed in `RB_ALLOWED_HOSTS`, so the health check treats a
  `403 forbidden_host` answer as alive.

## 11. Workers runtime and tooling facts (P3-01, verified 2026-10-03)

Sources: <https://developers.cloudflare.com/workers/wrangler/configuration/>,
<https://developers.cloudflare.com/workers/testing/vitest-integration/>,
<https://developers.cloudflare.com/workers/observability/errors/>,
<https://developers.cloudflare.com/changelog/post/2025-10-24-automatic-resource-provisioning/>,
<https://developers.cloudflare.com/changelog/post/2026-03-24-secrets-config-property/>. Checked locally with wrangler
4.144.0 / workerd 1.20260926.1.

- **Vitest integration renamed**: `@cloudflare/vitest-pool-workers` is now `@cloudflare/vitest-plugin` (1.x, Vitest
  ≥ 4.1), configured with the `cloudflareTest({ wrangler: { configPath }, miniflare })` Vite plugin;
  `defineWorkersConfig` and `cloudflare:test`'s `SELF`/`env` are deprecated in favour of `exports`/`env` from
  `cloudflare:workers`. Projects with different pools coexist in one root `vitest.config.ts`.
- **V8 coverage cannot attach to workerd** (`node:inspector` `Session` not implemented): `pnpm test:coverage` excludes
  the `worker` project (`--project=!worker`), and CI runs it separately (`pnpm test:workers`).
- **Main module exports**: workerd treats every named export of the `main` module as an entrypoint and refuses to start
  when one is not a handler (`Incorrect type for map entry …`). The entry file exports the default handler only.
- **Cross-request I/O**: I/O started by one request belongs to that request; awaiting it from another request is unsafe
  (a cancelled originator leaves waiters hanging, or throws "Cannot perform I/O on behalf of a different request").
  Since P3-12 the Worker shares one in-flight boot per isolate, but a waiter never trusts it: it waits at most
  `bootWaitMs`, and with `handle_cross_request_promise_resolution` (default since compatibility date 2024-10-14,
  [flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)) awaiting a promise of a
  request that has ended rejects at once with "This promise was created by a request that has since ended, so it can
  never settle" (seen in Workers Logs, 2026-12; P8-128): the waiter then takes over. Caching non-I/O results
  (keyring, Hono app, in-memory buckets) and binding objects is fine.
- **`env` identity**: the same `env` object is passed to every request of an isolate (observed under `wrangler dev`),
  so a per-isolate cache can key on it.
- **Automatic provisioning** (wrangler ≥ 4.45, open beta): D1/KV/R2 bindings without ids work in `wrangler dev`
  (local resources) and are created on the first `wrangler deploy`, which writes the ids back into the config file
  (only in an interactive terminal: see "Wrangler provisioning and the D1 binding by name", P8-81).
  The committed `apps/worker/wrangler.jsonc` therefore has no ids.
- **`secrets.required`** declares secret names: `wrangler deploy` fails when one is not set; `wrangler dev` then loads
  only those names from `.dev.vars`/`.env` and warns about missing ones (the Vitest integration prints the same warning;
  tests pass secrets through `miniflare.bindings`).
- **Rate Limiting binding** config: `"ratelimits": [{ "name", "namespace_id", "simple": { "limit", "period": 10 | 60 } }]`
  (GA since 2025-09); it works locally under `wrangler dev`. Semantics are per-location and eventually consistent (P3-04).
- **Bundle size**: `wrangler deploy --dry-run --outdir dist` (no account needed) bundles the Worker: 1.75 MiB raw,
  **339 KiB gzip** at P3-01, well under the Free plan's 3 MiB compressed limit. `pnpm build` runs this for `apps/worker`.
- No `nodejs_compat` flag is needed: every package is web-standard (ADR-0004).

## 11b. Measuring Worker CPU in CI (P3-10, 2026-10-03)

- In the **local** workerd that `@cloudflare/vitest-plugin` starts, `performance.now()`/`Date.now()` advance during CPU
  work (a 3e7-iteration busy loop read ~51 ms). Production workerd freezes timers until I/O (Spectre mitigation), so
  this only works locally. The clock ticks in whole milliseconds: per-iteration readings are quantised, so the
  benchmark compares a trimmed mean (fastest 90%) and times sub-millisecond work in batches.
- `console.log` output from tests inside this pool does not reach the terminal; results travel in `task.meta`, read from
  Vitest's JSON reporter (`--reporter=json`, `meta` per assertion).
- Numbers (`pnpm bench:cpu`, WSL2 dev machine, warm isolate, local D1 simulator; trimmed mean, ms): calibration job
  3.6; `crypto.decrypt` 0.013; `token.verify.d1` 4.1; `access.resolve.miss.d1` 4.7; `initialize` 4.5; `tools/list`
  cache hit 6.7 / miss 13.0; `whoami` 5.7; `run_nrql` 10 KB 7.3, 100 KB 9.4, ~500 KB 15.3; fresh Worker boot + first
  request 35.6. They run about 2-3x the production figures of P0-06 (2.8 ms p50 for 10 KB) because the wall time includes
  the local D1 simulator's latency and a slower machine. Only the **ratio to the baseline** is meaningful; the absolute
  values are not a prediction for Workers Free.
- What the numbers say: the D1 round trip is most of a miss (hit 6.7 vs miss 13.0 ms for `tools/list`); decrypting the
  stored key is negligible; the large-result cost scales with payload (about +6 ms from 100 KB to 500 KB).
- **Tool schemas dominated every MCP request (found 2026-10-05, P6-10).** `@modelcontextprotocol/server` 2.2.0 converts
  each tool's zod input *and* output schema to JSON Schema in `registerTool`, and again on every `tools/list`
  (`standardSchemaToJsonSchema`, no cross-instance cache). With one server per request (ADR-0005) that cost grew with the
  tool count: by P6-09 (~40 tools) `tools/list` (access-cache hit) read 10.5 ms against a 6.7 ms baseline (1.9x relative
  to calibration), `initialize` 1.8x. Fix: `buildMcpServer` hands the SDK each schema wrapped by `withCachedJsonSchema`
  (per-isolate `WeakMap`, frozen JSON; validation stays zod's). Tool definitions are static, not request data, so this
  does not break T21. After: `tools/list` hit 1.6 ms, `initialize` 1.0, `whoami` 1.6, `run_nrql` 10 KB 2.1 (calibration
  2.7). The baseline was re-taken with the fix so the gain is locked in.

## 12. Cloudflare D1 facts (P3-02, verified 2026-10-03)

Sources: <https://developers.cloudflare.com/d1/worker-api/d1-database/>,
<https://developers.cloudflare.com/d1/reference/migrations/>, <https://developers.cloudflare.com/d1/sql-api/foreign-keys/>.
Checked locally with wrangler 4.144.0 / `@cloudflare/vitest-plugin` 1.3.3 (Miniflare's D1); not yet against a remote
database.

- **No interactive transactions.** `batch()` sends several statements in one call and runs them as one SQL transaction
  (a failing statement rolls the whole batch back); otherwise D1 auto-commits each statement. Atomic
  read-decide-write therefore needs a single conditional statement.
- **Results:** `meta.changes` counts rows written; `RETURNING` works (`INSERT/UPDATE … RETURNING *` via `.all()`).
  BLOBs bind from `ArrayBuffer`/typed arrays and come back as byte arrays (`toBytes` normalises them).
- **Errors** read `D1_ERROR: UNIQUE constraint failed: users.email: SQLITE_CONSTRAINT (extended: …)`, with the plain
  SQLite message as `cause`; the constraint names match SQLite's, so one mapping serves both adapters.
- **Foreign keys are always enforced** (`PRAGMA foreign_keys` reads 1); D1 offers `PRAGMA defer_foreign_keys = true`
  for migrations that must violate them temporarily. SQLite ignores `PRAGMA foreign_keys` inside a transaction, so the
  D1 migration driver skips those statements (drizzle-kit emits them around table rebuilds).
- **Read retries:** D1 retries read-only queries (`SELECT`/`EXPLAIN`/`WITH`) up to twice on retryable errors; writes are
  not retried (changelog 2025-09-11).
- **`wrangler d1 migrations`** tracks applied files in its own `d1_migrations` table (`migrations_dir`,
  `migrations_pattern` for drizzle's nested layout since 2026-06). relic-bridge does not use it: the Worker runs the
  embedded migrations itself (ADR-0006 update P3-02).
- **Test isolation:** in `@cloudflare/vitest-plugin` 1.3.3 the local D1 database is shared by the tests of a file;
  tests that need an empty database drop the tables first (`wipeD1`).
- **Importing a SQL file** (P8-80, checked 2026-10-15; sources:
  <https://developers.cloudflare.com/d1/best-practices/import-export-data/>,
  <https://developers.cloudflare.com/d1/platform/limits/>, <https://developers.cloudflare.com/d1/get-started/>):
  `wrangler d1 execute <db> --remote --file <f>` uploads the file and runs it; "if the execution fails to complete, your
  DB will return to its original state". The file must not contain `BEGIN TRANSACTION` / `COMMIT` ("cannot start a
  transaction within a transaction") and must not create `_cf_KV`; use `PRAGMA defer_foreign_keys = true` where rows
  arrive before their parents. Limits: 100,000 bytes per SQL statement ("Statement too long": split multi-row
  `INSERT`s), 2 MB per string, BLOB or row, 100 bound parameters, 30 s per query, 5 GB per imported file. Indexes add a
  row written per indexed write, which counts against Workers Free's 100,000 rows written a day. Checked locally with
  wrangler 4.144.0 (`--local --file`): multi-line `CREATE TABLE` statements, `;`, `--` and quotes inside string literals,
  and `CAST(X'…' AS TEXT)` (NUL, newlines) import correctly, and a failing statement (a `CHECK` guard) leaves the local
  database unchanged too. `-y` answers the remote confirmation prompt. Not yet run against a remote database by the
  maintainers (the deploy report that led to P8-80 imported a hand-made file of the same shape remotely).

## 13. Workers Rate Limiting binding (P3-04, checked 2026-10-03)

- GA since 2025-09-19 (`ratelimits` in Wrangler config; the `unsafe` binding still works). Config per binding:
  `namespace_id` (string) and `simple: { limit, period }` with `period` 10 or 60 seconds only.
- API: `await env.X.limit({ key })` returns `{ success: boolean }`. No `peek`, no cost, no remaining count, no
  per-call limit: the limit is fixed by the binding's configuration.
- Counted per Cloudflare location and eventually consistent (permissive by design), so it is a backstop, not an exact
  limiter. Not verified here: whether calls count as subrequests (assumed not).
- Local: the workers vitest pool and `wrangler dev` simulate the binding; unit tests use a fake with the same shape.

## 14. Deploy button and provisioning (P3-05, checked 2026-10-03)

- **Deploy to Cloudflare button:** `https://deploy.workers.cloudflare.com/?url=<repo URL>` (a `/tree/<branch>/<dir>` URL
  selects a subdirectory). Cloudflare clones into the user's GitHub/GitLab, provisions KV/D1/R2/etc. bindings declared
  without ids, prompts for secrets named in `.dev.vars.example` / `.env.example`, and builds with Workers Builds.
  Not verified here: monorepo behaviour (our config aliases `../../packages/*`, so the build needs the whole clone) and
  the default build command; no account was used.
- **Automatic provisioning** (Wrangler >= 4.45, now in the config reference): bindings without ids are created on
  `wrangler deploy` with the Worker name as prefix, and ids are written back **into the config file used**. The setup
  script therefore deploys a git-ignored copy. Dashboard/Git deploys keep ids only in the dashboard. (Corrected by
  P8-81: the write-back happens only in an interactive terminal, and a binding with a `database_name` uses that name,
  not the Worker-name prefix; the setup script records the id itself.)
- **`secrets.required`** (2026-03-24): `wrangler deploy` and `versions upload` fail if a required secret isn't set on the
  Worker, so the setup script sets secrets before the first deploy. `wrangler secret bulk` (stdin JSON when no file is
  given) sets several at once without argv exposure. Whether `secret bulk` creates a not-yet-deployed Worker is not
  verified (pending decision).
- `wrangler deploy --var NAME:value` overrides a `vars` entry at deploy time; `wrangler secret list --format json` lists
  secret names only. A missing Worker is assumed to answer with API code 10007 (not verified).
- **Changing several secrets atomically** (P3-11, checked 2026-10-03): `wrangler secret put` creates and deploys a new
  version per call, so two calls deploy an intermediate version. `wrangler secret bulk` (JSON on stdin) creates, updates
  or (wrangler >= 4.97, `null` values) deletes up to 100 secrets in one request and one version; secrets not named are
  kept ([secret bulk](https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-bulk),
  [bulk secrets API](https://developers.cloudflare.com/changelog/post/2026-06-03-bulk-secrets-api/)). The master-key
  rotation runbook sets `RB_MASTER_KEY` and `RB_MASTER_KEY_PREVIOUS` this way.

## 15. WAF rate-limiting rules as an admin-API backstop (P3-13, checked 2026-10-03)

- Rate limiting rules are zone rules (dashboard: Security > Security rules > Create rule > Rate limiting rules). Free
  plan: 1 rule, counting characteristic preset to IP, 10 s period, action Block, 10 s mitigation; Pro 2 rules, Business 5.
  Counting only failed responses (`http.response.code in {401 403}` under "Increment counter when") is Business and up.
  Source: https://developers.cloudflare.com/waf/rate-limiting-rules/ (availability table) and
  https://developers.cloudflare.com/use-cases/solutions/stop-account-takeover-attacks/.


## 16. Identity providers for admin sign-in (P4-01, checked 2026-10-03)

- **GitHub** supports PKCE (S256 only) for OAuth apps and GitHub Apps since 2025-07-14; not required, but used when
  `code_challenge` is sent. GitHub does not distinguish public and confidential clients.
  Source: https://github.blog/changelog/2025-07-14-pkce-support-for-oauth-and-github-app-authentication/.
  Token endpoint `POST https://github.com/login/oauth/access_token` answers OAuth errors with **HTTP 200** and an
  `error` field (`Accept: application/json`). `GET /user/emails` (scope `user:email`) returns `primary` and `verified`
  per address; `GET /user/memberships/orgs/{org}` (scope `read:org`) returns `state: active | pending`, 404 when not a
  member. Organization OAuth app access restrictions can hide memberships until an org owner approves the app.
- **Google** OIDC: discovery at `https://accounts.google.com/.well-known/openid-configuration`; ID token `iss` is
  `https://accounts.google.com` **or** `accounts.google.com` (both documented); `hd` request parameter is only a hint,
  the `hd` claim must be checked. Supports PKCE S256, `client_secret_basic` and `client_secret_post`.
  Source: https://developers.google.com/identity/openid-connect/openid-connect.
- **Cloudflare Access**: the application token is in the `Cf-Access-Jwt-Assertion` header (also the `CF_Authorization`
  cookie, which we ignore); keys at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, RS256, `iss` = team
  domain, `aud` = array containing the application's AUD tag; service-token JWTs carry `common_name` and an empty
  `sub`, no `email`. Source: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/.
- **jose 6.2.12** (`panva/jose`, zero dependencies, WebCrypto; runs on Node and workerd): `createRemoteJWKSet` caches
  10 min by default, refetches for an unmatched `kid` only after `cooldownDuration` (30 s) and accepts a `[customFetch]`
  (used to inject the mock IdP); `jwtVerify` never accepts `alg: none`, and an `algorithms` allowlist excludes HMAC
  (key confusion). Already in the lockfile through `@modelcontextprotocol/client`, published 2026-09-05 (beyond the
  3-day `minimumReleaseAge`).
- **RFC 9207** (`iss` in the authorization response) is advertised by `authorization_response_iss_parameter_supported`;
  when advertised it must be present, when present it must equal the issuer.

## 17. Browser session cookies and CSRF signals (P4-02, from documentation 2026-10-03, not re-measured)

- **`__Host-` prefix** (RFC 6265bis §4.1.3.2): the browser accepts the cookie only with `Secure`, `Path=/` and no
  `Domain`, from a secure origin, so a sibling subdomain can neither set nor overwrite it (cookie tossing). Browsers
  refuse it over plain http, hence `rb_session` on http loopback (`parsePublicUrl` allows http only for loopback).
  Source: https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie#cookie_prefixes.
- **SameSite**: `Lax` cookies are sent on top-level `GET` navigations from other sites and withheld on cross-site
  subresources, `fetch`, and `POST` forms; `Strict` cookies are withheld on any request whose navigation chain started
  on another site, including the redirect chain IdP → `/auth/callback` → `/admin`, so the first admin page after an
  IdP sign-in would arrive without the session. Source: RFC 6265bis §5.2 ("same-site" requests and redirects),
  https://web.dev/articles/samesite-cookies-explained.
- **Fetch metadata**: `Sec-Fetch-Site` is `same-origin`, `same-site`, `cross-site` or `none` (user-initiated: typed
  URL, bookmark), sent by Chromium, Firefox and Safari (16.4+) on every request. Source:
  https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Sec-Fetch-Site and https://web.dev/articles/fetch-metadata.
- **`Origin`** is sent on every `POST`/`PUT`/`PATCH`/`DELETE` by current browsers, same-origin ones included (Fetch
  standard, "append a request `Origin` header"); `GET`/`HEAD` same-origin requests may omit it. OWASP's CSRF cheat
  sheet recommends a synchronizer token plus Origin/fetch-metadata verification as defence in depth.
  Source: https://fetch.spec.whatwg.org/#origin-header,
  https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html.
- Session guidance (idle 15-30 min, absolute 4-8 h for high-value apps; rotate the id at login; server-side
  invalidation on logout): https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html. We default
  to 30 min / 12 h (a personal admin used from a phone) and let `RB_SESSION_*` tighten it.

## 18. Server-rendered admin UI: Hono JSX, CSP and fetch metadata (P4-03, from documentation 2026-10-03)

- **Hono JSX** (hono 4.13): `jsx: react-jsx` + `jsxImportSource: hono/jsx` (or the per-file pragma
  `/** @jsxImportSource hono/jsx */`, which esbuild/wrangler, rolldown/tsdown and Vitest all honour). Children and
  attribute values are escaped; `raw()` / the `html` helper and `dangerouslySetInnerHTML` are the only ways around it.
  A rendered element's `toString()` is a string when no component is async. `app.route()` keeps a sub-app's
  `onError` for its routes. Source: https://hono.dev/docs/guides/jsx, https://hono.dev/docs/helpers/html.
- **CSP**: `default-src 'none'` plus `script-src 'self'` / `style-src 'self'` covers pages with no inline code (no nonce
  needed). `form-action 'self'` also applies to redirects after a form post in Chromium, so sign-out may redirect only
  within the origin. `frame-ancestors 'none'` supersedes `X-Frame-Options` (kept for old browsers).
  `require-trusted-types-for 'script'` makes string-to-HTML sinks throw (Chromium; others ignore it). Source:
  https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy,
  https://w3c.github.io/trusted-types/dist/spec/.
- **SRI** on same-origin `<script>`/`<link>` needs no `crossorigin` attribute. Source:
  https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity.
- **Resource isolation with fetch metadata**: allow `Sec-Fetch-Site` `same-origin` / `same-site`* / `none`, plus
  cross-site requests with `Sec-Fetch-Mode: navigate` and a `GET` method and a `Sec-Fetch-Dest` other than
  `object`/`embed`; refuse the rest. We are stricter: `same-site` is refused (subdomains are not trusted) and a
  navigation must be `Sec-Fetch-Dest: document` (frames are refused here too, besides `frame-ancestors`). Source:
  https://web.dev/articles/fetch-metadata.
- **`__Host-` cookies need `Path=/`**: the flash cookie (`__Host-rb_flash`) is therefore site-wide, short-lived
  (60 s) and carries only a message code. Source: RFC 6265bis §4.1.3.2.
- **axe-core in jsdom**: rules run on the DOM. `color-contrast` needs layout and is reported "incomplete" in jsdom, so
  token contrast is computed from the stylesheet (WCAG 2.x relative luminance) instead. Source:
  https://github.com/dequelabs/axe-core/blob/develop/doc/API.md.

## 19. Revoking GitHub OAuth user tokens (P4-13, checked 2026-10-04)

Source: <https://docs.github.com/en/rest/apps/oauth-applications#delete-an-app-token>

- `DELETE https://api.github.com/applications/{client_id}/token` with JSON body `{"access_token": "<token>"}`.
  Authentication is HTTP Basic with the OAuth app's client id and client secret (not the user token).
  `204 No Content` on success; `404` when the token is unknown or already revoked; `422` on validation failure or when
  the endpoint is being spammed. Revoking the token ends that one token only; the user's app authorization stays.
- relic-bridge treats `204` and `404` as done, anything else (and network errors or timeouts) as a failed, logged
  best-effort revocation.

## 20. OAuth consent page in the browser (P5-04, measured 2026-10-05 with Playwright's Chromium)

- **`form-action` and the redirect after a consent post.** With the admin UI policy (`form-action 'self'`), posting the
  consent form to our origin and answering `303 Location: http://127.0.0.1:<port>/callback?code=…` is blocked by
  Chromium (the navigation never reaches the client; `e2e/oauth.spec.ts` times out waiting for the callback). Adding
  the redirect URI's origin to `form-action` fixes it. CSP3 host sources have no syntax for IPv6 literals, so an
  `http://[::1]` redirect needs the `http:` scheme source. Source: https://www.w3.org/TR/CSP3/#directive-form-action
  (the check applies to "navigations … including redirects" in Chromium; measured, not assumed).
- **The provider's consent helpers** (`beginConsent` / `approveConsent` / `isConsentRemembered` in
  `@cloudflare/workers-oauth-provider` 1.2.1): a 10-minute encrypted transaction in KV bound to the browser by a
  `__Host-` cookie per transaction, and remembered consent in an HMAC-signed `__Host-…approvals` cookie keyed by client,
  redirect URI, resource and an optional subject. `__Host-` cookies need `Secure`, which an `http://localhost`
  development instance can't rely on, and the remembered-consent cookie stores scopes only (not which relic-bridge grant
  was chosen) and can't be revoked server-side; relic-bridge keeps the request in the URL (re-validated each step) and
  remembered approvals in its own `kv` rows instead. Source: `node_modules/@cloudflare/workers-oauth-provider/dist/oauth-provider.js`
  (`src/oauth-consent.ts` region).

## 21. Refresh token reuse intervals (P5-09, checked 2026-10-05)

- **Okta** "grace period for token rotation": after a refresh token is rotated, the previous one stays valid for the
  configured time so clients can still get the new token; default **30 s**, settable 0-60 s.
  <https://developer.okta.com/docs/guides/refresh-tokens/main/>
- **Auth0** "refresh token reuse interval": accounts for network lag; up to 2,592,000 s (30 days). During the window
  breach detection does not apply and a **new** rotating refresh token is issued; only the previous token may be reused,
  exchanging the second-to-last one triggers breach detection.
  <https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation>,
  <https://support.auth0.com/center/s/article/Refresh-token-leeway>
- Same symptom in another MCP server: FastMCP's OAuth proxy rotated refresh tokens with no grace period and lost
  sessions under concurrent `/token` requests (<https://github.com/PrefectHQ/fastmcp/issues/4901>).
- relic-bridge (ADR-0013) is narrower than both: the replay returns the **same** successor pair (no new token per
  reuse), only while that successor is still current, only for the same client, ≤ 120 s.

## 22. NRQL LIKE escapes and comment markers in identifiers (P6-23, NOT measured)

Two facts the code relies on were not verified live because the run had no New Relic key:

- `likePattern` (`tools/apm.ts`) escapes `%` and `_` with a backslash. Whether NRQL `LIKE` treats `\_` / `\%` as literals
  is unconfirmed; if it does not, a value with `_` matches by wildcard (wider, never a leak) or nothing.
- `nrql.identifier` allows `--`, `//` and `/*` inside backticks. Only `get_attributes` `event_type` takes a user value.

`pnpm test:live` now carries one probe for each (`packages/core/test/live/nerdgraph.live.ts`). Run it with
`RB_LIVE_API_KEY` / `RB_LIVE_ACCOUNT_ID`, then replace this section with the measured result.

## 23. Workers Cache API for the query cache (P7-02, from documentation 2026-10-06, not measured on a deployment)

Sources: developers.cloudflare.com/workers/runtime-apis/cache/, /workers/platform/limits/ (Cache API limits),
/cache/concepts/default-cache-behavior/.

- The Cache API is per data center: entries are not replicated to other locations and `cache.put` does not take part
  in tiered caching. `caches.open(name)` gives a named cache next to `caches.default`.
- `put()` honours `Cache-Control` on the stored response (and `Expires`, `ETag`, `Last-Modified`, `Cache-Tag`); a
  response with `private`, `no-store`, `no-cache` or `max-age=0` is not stored, and one with `Set-Cookie` is never
  stored. relic-bridge therefore stores `Cache-Control: max-age=<ttl>` only and re-checks the expiry it encrypted into
  the body.
- Calls per request (`put`, `match`, `delete`): 50 on Free, 1,000 on Paid, **sharing the subrequest quota** with
  `fetch()`. The query cache spends one unit of the request budget per Cache API call and stops using it once half of
  the budget is gone; the Free preset defaults to the isolate memory store only.
- "Workers deployed to custom domains have access to functional cache operations"; Cache API calls in the dashboard
  editor and Playground previews have no effect, and the Cache API is unavailable behind Cloudflare Access. Expect
  misses on other hostnames (e.g. `workers.dev`).
- Workers Caching (the newer cache in front of a Worker, configured with `Cache-Control` on Worker responses) is a
  separate mechanism; relic-bridge does not use it (MCP responses are per caller and never cacheable).
- **NEW-28 (review 4, v0.11.0; 2026-10-16, from documentation and code, not re-measured on the deployment):** three
  identical `run_nrql` calls on a deployed Worker all said `cache: {status: "miss", stored: true}`. Sources:
  developers.cloudflare.com/workers/runtime-apis/cache/ ("Workers deployed to custom domains have access to
  functional `cache` operations"; contents "do not replicate outside of the originating data center"; no effect in the
  dashboard editor / Playground; unavailable behind Access) and /workers/cache/limitations/ (the Cache API "does not
  read through", only caches when `put()` is called, no tiered caching). The docs list custom domains (and
  `*.pages.dev` for Pages Functions) as the working cases and say nothing of `workers.dev`; it is widely reported as a
  no-op there. Why the store reported `stored: true`: `put()` resolves without error where the Cache API is a no-op,
  and `QueryCache.put` counted the isolate memory tier too. The memory tier serves later requests of the same
  isolate only, so requests that land on another isolate (or, on a plan with `RB_QUERY_CACHE=memory`, anything not in
  the isolate) are misses. Cache keys were checked and are stable across calls (scope per grant, credential, key
  hash, accounts, limits, normalised NRQL, time bucket; nothing per request). `put` is awaited inside the request,
  so `ctx.waitUntil` is not the cause. Fix: the Cache API store reads its first write back (once per isolate, and
  every 5 minutes while it fails); an entry that cannot be read back marks the store unavailable, it is skipped (no
  more Cache API calls or budget) and `cache.note` explains that results are not shared across isolates.
  `stored` stays true when the memory tier took the entry. A custom domain or route on a Cloudflare zone makes the
  colo tier work.
- workerd in `@cloudflare/vitest-plugin` implements `caches.open` / `match` / `put` locally (used by
  `apps/worker/test/query-cache.test.ts`).

## 24. New Relic UI link formats (P7-03, NOT verified in a browser)

- Entity permalink `https://one.newrelic.com/redirect/entity/<guid>` (EU: `one.eu.newrelic.com`): the documented
  entity permalink; works for dashboards. Used for `entity_guid`.
- Query builder: `/launcher/data-exploration.query-builder?pane=<base64 JSON>` with
  `{"nerdletId":"data-exploration.query-builder","initialActiveInterface":"nrqlEditor","initialQueries":[{"accountId":N,"nrql":"..."}]}`,
  recalled from New Relic launcher links, not checked.
- Issue page `/alerts-ai/issues/<issueId>?account=<id>`: a best guess, not checked.
- No UI host is documented for the JP region, so JP gets no links.
- NerdGraph `aiIssues.issues.deepLinkUrl` and `errorsInbox.errorGroups.url` return long base64 `launcher?pane=` URLs (about
  1 KB each). They are not requested any more (P8-25, BUG-05): output shaping cut them with `…`, which broke them and made
  25 issues about 30 KB. Tools build the short permalinks above from validated ids instead.

## 25. MCP Apps extension (P7-04, from the specification 2026-10-06, not run in a real host)

Sources: github.com/modelcontextprotocol/ext-apps `specification/2026-01-26/apps.mdx` and `src/spec.types.ts`
(`LATEST_PROTOCOL_VERSION = "2026-01-26"`; a `draft` folder exists), via Context7 `/modelcontextprotocol/ext-apps`.

- Extension id `io.modelcontextprotocol/ui`; a host declares `capabilities.extensions["io.modelcontextprotocol/ui"]
  .mimeTypes: ["text/html;profile=mcp-app"]`. The spec suggests (SHOULD-level example) registering UI tools only for
  such clients; unknown `_meta` is ignored by others. MCP 2026-07-28 / SDK 2.2 carry client capabilities in request
  `_meta` (`CLIENT_CAPABILITIES_META_KEY`), which P7-16 uses on the stateless transport (checked, SDK 2.2.0 with the
  SDK client in tests): `McpServer.server.getClientCapabilities()` is backfilled per request on 2026-07-28 and holds the
  `initialize` value on a 2025-era stdio connection; a stateless 2025-era HTTP request has no capabilities at all. The
  `tools/list` and `resources/list` handlers get no request context, so the view link and resource are switched per
  request by reading the registered tool's `_meta` and the resource's `enabled` as getters.
- UI resources use the `ui://` scheme and MIME `text/html;profile=mcp-app`. Content `_meta.ui`: `csp`
  (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`; empty or omitted = none),
  `permissions`, `domain`, `prefersBorder`.
- Tools link with `_meta.ui.resourceUri`; `_meta.ui.visibility` (default `["model","app"]`) controls whether the app may
  call the tool. The flat `_meta["ui/resourceUri"]` is deprecated "and will be removed before GA".
- Host default CSP when `ui.csp` is omitted: `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'
  'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'`. Web hosts must use a sandbox proxy
  on a different origin (`allow-scripts allow-same-origin`), `frame-src 'none'` and `object-src 'none'` by default.
- View ↔ host: JSON-RPC 2.0 over `postMessage`. The view sends `ui/initialize` (`appInfo`, `appCapabilities`,
  `protocolVersion`), gets `hostContext` (theme `light`/`dark`, `styles.variables` with standard names such as
  `--color-background-primary`, `locale`, `timeZone`, `containerDimensions`, ...), then sends
  `ui/notifications/initialized`. The host must not send anything before that. It then sends
  `ui/notifications/tool-input` and `ui/notifications/tool-result` (the `CallToolResult`: `content`,
  `structuredContent`, `_meta`, `isError`), `host-context-changed`, `tool-cancelled`, and the request
  `ui/resource-teardown`. The view reports `ui/notifications/size-changed` (`width`, `height`).
- Not verified: which Claude surfaces render MCP Apps today, whether any host still needs the deprecated flat key, and
  whether a host injects anything into the page that the view's own `<meta>` CSP would block.


## 26. NerdGraph mutations used by the write tools (P7-09, from documentation 2026-10-06, NOT run live)

No mutation was sent to New Relic (the autonomous run may not change real accounts). The P0-09 introspection
(`spikes/nerdgraph/results/raw/introspection.json`) holds the query type only, so the input and result **types** below
are verified there, and the **root fields and argument names** come from New Relic's documentation:

- `changeTrackingCreateEvent(changeTrackingEvent: ChangeTrackingCreateEventInput!, dataHandlingRules:
  ChangeTrackingDataHandlingRules)` → `ChangeTrackingCreateEventResponse { changeTrackingEvent { … } messages }`
  (docs.newrelic.com/docs/change-tracking/change-tracking-graphql, via Context7 `/websites/newrelic`). Input fields
  (introspection): `categoryAndTypeData { kind { category, type } categoryFields { deployment { version! commit changelog
  deepLink } featureFlag { featureFlagId! } } }`, `entitySearch { query! }` (one entity; docs example `id = '<guid>'`),
  `description`, `shortDescription`, `user`, `groupId`, `timestamp`, `customAttributes` (not sent). "category and type
  should match the prefix and suffix of the CategoryType enum" (`DEPLOYMENT__BASIC` → `DEPLOYMENT` / `BASIC`); the docs
  example uses lower case (`deployment` / `basic`), so case sensitivity is unverified. `validationFlags:
  [FAIL_ON_FIELD_LENGTH]` refuses over-long fields instead of truncating them.
- `aiIssuesAckIssue(accountId: Int!, issueId: ID!)` and `aiIssuesResolveIssue(accountId: Int!, issueId: ID!)` →
  `AiIssuesIssueUserActionResponse { result { accountId action issueId } error }` (result type and the
  `AiIssuesIssueUserAction` enum `ACK`, `UNACK`, `RESOLVE`, … are in the introspection; the field and argument names
  are from New Relic's alerts NerdGraph examples, not found in Context7). Sent with the `AiIssues` experimental opt-in
  header like the reads.
- To verify (owner, P7-09 pending decision): one `dry_run` and one real call of each tool on a test entity / issue, in
  US and EU.
- **aiIssues read lag (verified live 2026-10-16, US, P8-100):** `aiIssuesAckIssue` and `aiIssuesResolveIssue` worked on a real
  sandbox issue, and each wrote an `NrAiIssue` event (`acknowledge`, `close`). Reads trail the mutation: `aiIssues.issues`
  calls made within about 2 seconds of the acknowledge still returned `acknowledgedAt: null`, while seconds later the
  `isAcknowledged` filter matched and `acknowledgedAt` was set. Before the acknowledge, a lookup by id (`filter: { ids }`)
  returned `state: CREATED` for about 20 minutes while the list returned `ACTIVATED` for the same issue; after the
  acknowledge both said `ACTIVATED`. The close read back at once. relic-bridge therefore adds a note to an applied
  acknowledge or close that a read (or dry run) right after it may still show the old state. Both tools are idempotent,
  so a stale read never causes a wrong write.
- **Issue state across tools and unnamed `AIOPS/ISSUE` entities (P8-107, 2026-10-16):** `list_recent_issues`, the lookup
  behind `acknowledge_issue` / `close_issue` (and so their dry runs) and `generate_alert_insights_report` all send the
  same `AI_ISSUES_QUERY` and show the same `state` field, so the `CREATED` vs `ACTIVATED` split is not a different
  field or query; the only difference is the filter (`ids` for the lookup, none or `states` for the list). The P8-100
  attribution to read lag does not fit the mobile report either: the lookup said `CREATED` for ~20 minutes with no
  write in flight. Likeliest cause, not reproduced: aiIssues is built from lifecycle events (`NrAiIssue`: `create`,
  `activate`, `acknowledge`, `close`) and the `ids` filter can return an older record next to the current one; the
  lookup took the first. All issues in the sandbox were closed when checked, and closed issues read the same everywhere,
  so this could not be confirmed live. The fix reads the freshest record per issue id (latest `updatedAt`, then the
  furthest state CREATED < ACTIVATED < DEACTIVATED < CLOSED) in the lookup and the list. When an issue id comes back with
  more than one record, the result carries a note ("New Relic returned N records for issue <short id> (states: ...); the
  newest is shown.", `recordsNote` in `list_recent_issues`, the note in the ack/close result and the report notes) and a
  `warn` log line with the record count and states only. If that note ever appears, capture the raw `RbAiIssues`
  response for the id: it confirms the cause. `relatedEntities` returns `AIOPS/ISSUE` entities with an empty
  `entity.name` (checked live: two issues, `name: ""`, relationship `CONNECTS_TO`, guid decodes to
  `<account>|AIOPS|ISSUE|<issueId>`). The issue title is not available in that request, so the row gets
  `(unnamed issue <first 8 of the id>)` and `nameIsFallback: true`.
- `dashboardCreate(accountId: Int!, dashboard: DashboardInput!)` → `DashboardCreateResult { entityResult { guid
  accountId name permissions … } errors { description type } }` (P7-19). Unlike the notes above, the P0-09
  introspection **does** hold `RootMutationType` (396 fields; re-checked 2026-10-06), and this field, its arguments and
  every input type are verified there: `DashboardInput { name! description permissions! pages! variables }`,
  `DashboardPermissions` = `PRIVATE | PUBLIC_READ_ONLY | PUBLIC_READ_WRITE`, `DashboardPageInput { name! description
  guid widgets! }`, `DashboardWidgetInput { title layout { column row width height } visualization { id }
  configuration rawConfiguration link linkedEntityGuids … }`, `DashboardWidgetConfigurationInput { area bar billboard
  line pie table { nrqlQueries: [DashboardWidgetNrqlQueryInput { accountId: Int!, query: Nrql! }] } markdown { text! }
  }`, `DashboardCreateErrorType` = `INVALID_INPUT`. **Unverified:** the `viz.<type>` visualization ids (from New
  Relic's dashboard JSON docs), whether typed `configuration` alone renders without `rawConfiguration`, the 12-column
  grid, and whether a dashboard created with an API key is owned by (and private to) the key's user. Not run live.

## 27. Durable Objects for the shared limiter (P7-10, from documentation 2026-10-06, not measured on a deployment)

Sources: Cloudflare docs via the Cloudflare docs search, pages updated 2026-09-28/30:
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[Durable Object class exports](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/),
[legacy migrations](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/),
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests).

- **Free plan:** Durable Objects are available on Workers Free, **SQLite-backed only**. Free limits per day: 100,000
  requests, 13,000 GB-s duration, 5 M rows read, 100,000 rows written, 5 GB stored. Over a limit, "further operations of
  that type will fail with an error" until 00:00 UTC (the limiter falls back to per-isolate counting). Paid: 1 M requests
  and 400,000 GB-s per month included, then $0.15 per million requests and $12.50 per million GB-s; SQLite rows priced
  like D1; SQLite storage billing on Paid since January 2026, never on Free.
- **Billing units:** every RPC method call on a stub is its own billed request (calls on an `RpcTarget` returned by a call
  share that session). Duration is wall clock while the object is active or idle but not eligible for hibernation (for
  example with a pending `setTimeout`); idle objects eligible for hibernation are not billed. Key-value `get`/`put`/
  `delete` are billed as rows read/written; each `setAlarm()` is one row written.
- **Configuration:** new namespaces must be SQLite-backed (key-value backed namespaces cannot be created on accounts
  without one since 2026-07-09). New Workers should declare classes with the declarative `exports` field
  (`{ "Class": { "type": "durable-object", "storage": "sqlite" } }`, changelog 2026-06-30) instead of the `migrations`
  array; a Worker uses one or the other, and once deployed with `exports` it cannot go back to `migrations`. Wrangler
  4.144 accepts `exports` (`wrangler deploy --dry-run` lists the binding). Lifecycle changes apply only through
  `wrangler deploy`, not `wrangler versions upload`. A class in code but not in `exports` is ignored (no namespace).
- **Subrequests:** on Free, requests to Cloudflare services count against 1,000 per invocation, separate from the 50
  external subrequests NerdGraph uses (Workers limits page; Durable Objects are assumed to be a "Cloudflare service" here,
  the page names R2, KV and D1 explicitly).
- **Placement and latency:** an object runs in one data center (chosen near its first caller), so each call from a far
  isolate pays a network round trip; not measured.
- **Local tests:** `@cloudflare/vitest-plugin` runs the objects in workerd with real stubs (`runInDurableObject`,
  `runDurableObjectAlarm`, `evictDurableObject`); workerd may run a due alarm on its own before the test triggers it.
- **NerdGraph side:** New Relic guarantees 25 concurrent requests per user (§2); P0-09 saw 30 parallel light queries
  queued without a 429, so the 429 the shared limiter prevents was simulated in tests (a mock answering 429 above the
  limit), not observed.

## 28. OS keychain tools (P7-11, from documentation and man pages, macOS and Windows NOT run)

- **Why not a library:** `keytar` is archived (2022); `@napi-rs/keyring` is a maintained native addon shipped as
  per-platform optional dependencies, which would break the one-file publishable package (P1-15 `EXPECTED_FILES`) and
  `npx` installs on unlisted platforms. Shelling out adds no dependency.
- **macOS:** `security add-generic-password -w <pw>` puts the password in argv (visible in `ps`); with `-w` last and no
  value it prompts on the tty. `security -i` reads commands from stdin, which keeps the value out of the process list.
  `find-generic-password -s S -a A -w` prints the password; exit 44 is `errSecItemNotFound`. Interactive mode's exit
  status for a failed command is not documented, so `keychain set` always reads back.
- **Linux:** `secret-tool store --label=L attr value ...` reads the secret from stdin; `lookup` prints it and exits 1 with
  no output when nothing matches; `clear` removes. Without a Secret Service on the session bus it prints
  `The name org.freedesktop.secrets was not provided by any .service files` (seen on WSL2 without gnome-keyring),
  which the backend reports as "no Secret Service" rather than "no entry".
- **Windows:** no built-in cmdlet for Credential Manager; the `Windows.Security.Credentials.PasswordVault` WinRT class is
  reachable from Windows PowerShell 5.1 (not PowerShell 7). The script goes in `-EncodedCommand` (no secret in it) and the
  value on stdin. PasswordVault entries are per user and readable by that user's processes.
- **WSL2:** `uname` is Linux, so the libsecret backend is used; the Windows credential store is a different trust
  domain and is not bridged.

## 29. Atomic quota counters on SQLite, D1 and Durable Objects (P7-12, tested in node:sqlite and workerd, not measured on a deployment)

Sources: SQLite [UPSERT](https://www.sqlite.org/lang_upsert.html) and [RETURNING](https://www.sqlite.org/lang_returning.html),
[D1 SQL statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/),
[Durable Object storage and input gates](https://developers.cloudflare.com/durable-objects/api/storage-api/).

- `INSERT ... ON CONFLICT(...) DO UPDATE SET c = c + 1 WHERE <cap check> RETURNING c` is one statement: when the `WHERE`
  is false no row is updated and `RETURNING` yields nothing, so "refused at the cap" is "no row back". It works on
  `node:sqlite` and (same engine) on D1, where it is the only way to a cap that concurrent isolates cannot overshoot, because
  D1 has no interactive transactions. In the `DO UPDATE ... WHERE` the unqualified column is the stored row; `excluded.` is
  the row proposed for insertion (a first insert is never checked, which is why a cap of at least 1 is required).
- A D1 `prepare(...).all()` on a statement with `RETURNING` returns the rows (the existing adapter does this for `INSERT ...
  RETURNING *`); `.run()` returns only `meta.changes`.
- D1 limits a statement to 100 bound parameters: the usage read is bounded to 50 grants x 4 periods (54).
- A Durable Object runs JavaScript for one event at a time, but an `await` lets another event in. A first version that
  read a counter with `storage.get`, checked it and wrote it with `storage.put` overshot a cap of 8 by one in about one run
  in three (four isolates, 20 parallel calls), whatever the input-gate documentation suggests for such code. The final
  version uses the SQLite storage API of the SQLite-backed class (`ctx.storage.sql.exec`, synchronous): the cap check and the
  increment are one `INSERT ... ON CONFLICT DO UPDATE ... WHERE ... RETURNING` with no `await` before the result is used, and
  the same load held the cap in each of 14 consecutive runs. An error thrown inside the object that crosses RPC
  also reaches the runtime as an unhandled error, so the quota methods return refusals instead of throwing.
- UTC period keys (`d2026-10-06`, `m2026-10`) sort lexicographically in time order, which is how the object's cleanup alarm
  tells ended periods from current ones.

## 30. MCP Registry metadata and unauthenticated discovery (P7-14, from documentation 2026-10-06, nothing published)

Sources: [server.json format](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/generic-server-json.md),
[server.schema.json 2025-12-11](https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json),
[2026-07-28 authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization),
[SEP-1649 / SEP-2127 server cards](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1649).

- The newest registry schema is still `2025-12-11` (no 2026 version found). Required: `name` (reverse DNS
  `^[a-zA-Z0-9.-]+/[a-zA-Z0-9._-]+$`, 3-200 characters), `description` (≤ 100 characters), `version` (a specific
  version: ranges, `1.x` and `latest` are rejected). Optional: `title` (≤ 100), `websiteUrl`, `repository`
  (`url`, `source`, optional `subfolder`, `id`), `packages`, `remotes`, `_meta` under
  `io.modelcontextprotocol.registry/publisher-provided`.
- A package needs `registryType` (`npm`, `pypi`, `nuget`, `oci`, `mcpb`, …), `identifier` and `transport`
  (`stdio`; `streamable-http` / `sse` need a `url`); `environmentVariables` entries take `name`, `description`,
  `isRequired`, `isSecret`, `format`, `default`, `choices`. npm packages prove the namespace with `mcpName` in
  `package.json` equal to `name`; `io.github.<user>/…` names are verified by GitHub sign-in in `mcp-publisher`.
- **Organization namespaces** (2026-12-08, from the registry's
  [authentication](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx)
  and [GitHub Actions](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/github-actions.mdx)
  pages): `io.github.<org>/*` is granted only to an **Owner** of the organization, and the interactive
  `mcp-publisher login github` cannot prove it (a GitHub App user token reads no organization memberships, so only
  `io.github.<user>/*` is granted; [registry#1468](https://github.com/modelcontextprotocol/registry/issues/1468)). What
  works: a personal access token (`login github --token`; classic `read:org`, or fine-grained *Members: read* owned by
  the org) or GitHub Actions OIDC (`login github-oidc`, `id-token: write`, no secret).
- **Publishing from CI** (2026-12-08, P8-125; registry docs above, `mcp-publisher` 1.8.23 run locally, registry source
  [`internal/service/versioning.go`](https://github.com/modelcontextprotocol/registry/blob/main/internal/service/versioning.go)):
  the docs pin `mcp-publisher` to a release tag and verify `mcp-publisher_<os>_<arch>.tar.gz.sigstore.json` with
  `cosign verify-blob --certificate-identity https://github.com/modelcontextprotocol/registry/.github/workflows/release.yml@refs/tags/<tag>`
  (issuer `https://token.actions.githubusercontent.com`); each release also carries `registry_<v>_checksums.txt`
  (with its own `.sigstore.json`), which lists the `mcp-publisher` archives. `login github-oidc` binds
  the OIDC audience to the `--registry` URL ("invalid audience" = publisher too old). `mcp-publisher validate [file]`
  needs no login and validates against the live registry. `GET /v0/servers/<url-encoded name>/versions/<v>` answers
  `200` for a listed version and `404` (`Server not found`) otherwise, which is exact where `?search=` is a substring
  match. `isLatest` follows semver order (non-semver versions by publication time, semver always higher), so a
  backport published after a newer version does not become latest. The response carries `status`, `publishedAt` and
  `isLatest` under `_meta["io.modelcontextprotocol.registry/official"]`.
- `remotes` URLs may hold `{variables}`, but a self-hosted server has no single URL, so relic-bridge lists only the npm
  package.
- The 2026-07-28 authorization page says authorization is optional for MCP implementations, that clients MUST send the
  token on every HTTP request, and that invalid or missing tokens get `401`; it neither requires nor forbids serving
  `initialize` / `tools/list` without a token. Partial unauthenticated access is therefore a server choice, which is why
  relic-bridge keeps it opt-in and limited to the static catalog. Stdio servers take credentials from the environment
  and do not follow the HTTP authorization flow.
- MCP Server Cards (`/.well-known/mcp/server-card(s).json`) are still a draft SEP (SEP-2127 superseding SEP-1649) with
  no settled path; not implemented. relic-bridge's own `/.well-known/relic-bridge/tools.json` is project-specific and can
  be replaced once a card format is ratified.


## 31. MCP elicitation for write confirmation (P7-20, SDK 2.2.0 types and tests, no real client verified)

- 2026-07-28 removes server-to-client requests: a `tools/call` handler returns `input_required` with embedded
  `inputRequests` (`inputRequired({ inputRequests: { key: inputRequired.elicit({ message, requestedSchema }) } })`); the
  client fulfils them through its `elicitation/create` handler and repeats the call with `inputResponses` (bare
  `ElicitResult`: `action` `accept`/`decline`/`cancel`, `content`). It works on stateless HTTP, Node and Workers
  (tested through both hosts). `requestState` is optional, opaque and must be integrity-protected if it carries
  authority; relic-bridge uses none (the question key is the SHA-256 of the message).
- On a 2025-era connection the SDK's default-on legacy shim fulfils the same `input_required` return with a real
  `elicitation/create` request (needs the `initialize` state: stdio, not stateless HTTP) and re-enters the handler.
  `ServerOptions.inputRequired.roundTimeoutMs` (default 10 min) bounds a wait; relic-bridge sets 5 min; `maxRounds`
  (default 8).
- The server checks the declared capabilities before returning an embedded elicitation (an unsupported one answers
  `-32021`), so relic-bridge only asks when `getClientCapabilities().elicitation` is present (empty object or `form`).
- Form schemas are restricted to flat primitives; a single boolean `confirm` is used. Whether a client shows `message`
  as plain text or Markdown is unknown; the message is therefore plain lines with quoted values.
- Not verified: Claude Code, Claude Desktop, VS Code and mobile behaviour with these forms.

## Golden metrics and time buckets (P8-21, live test run 2026-10-12)

- A `TIMESERIES` result ends with a bucket that is still filling: its `endTimeSeconds` lies after "now" and its value is
  partial, or empty (a rate read as 0). `get_golden_metrics` leaves such buckets out (compared with the server clock)
  before taking the latest value and the trend; a window with an explicit past `UNTIL` has none.
- The halves of one window are only the fallback trend (P8-30): they can contradict tools that compare with the previous
  window (a window that is up overall but lower in its later half). The trend is now one extra aggregate query per metric,
  `<golden NRQL> SINCE … COMPARE WITH <window seconds> ago`, whose two rows (`comparison` current / previous) give the change.
  Counted in the declared cost (two queries per metric) and checked against `maxWindowDays` (width and lookback, P8-24)
  first; beyond the limit, with a golden query that has its own SINCE/UNTIL/COMPARE, or when the query fails, the halves
  method applies and says so. The `seconds` unit in `COMPARE WITH` is accepted by the limits layer; not yet measured live.
- Golden queries from NerdGraph may already carry `TIMESERIES` (with `SLIDE BY`): `timeseries: false` strips it.
- The limits layer notes (`LIMIT MAX replaced with …`) are the same for every metric of an entity: shown once.

## Same-named entities across domains (P8-20, live test run 2026-10-12)

- An APM application with browser monitoring has a BROWSER/APPLICATION entity with the same name in the same account, so a
  name search without a domain matches both. `domain` and `type` are entity-search filters (`domain = 'APM'`), sent through
  `entityQuery` and part of the resolver cache key.
- Tools that only make sense for APM (transactions, deployment impact, threads, GC) pin the search to `domain = 'APM'`;
  other name-taking tools take an optional `domain` / `type` and report ambiguity (with candidates) otherwise.

## Window verdicts and seasonality (P8-22, live test run 2026-10-12)

- Comparing two adjacent windows across a daily traffic trough (or peak) moves throughput and latency without any
  deployment: the control run (same time of day one day earlier, nothing deployed) gave the same "regression".
- Rules: error rate changed when |z| >= 3 (pooled two-proportion) and at least 5 errors more or fewer than the before
  rate predicts; throughput changed when beyond 25% and |z| >= 3 (Poisson, equal windows: (n2 - n1) / sqrt(n1 + n2));
  latency changed beyond 15% and 5 ms (P8-31 adds |z| >= 3, below).
- Latency z (P8-31): the window query adds `stddev(duration)`. Average latency uses Welch's z,
  (m2 - m1) / sqrt(s1^2/n1 + s2^2/n2). p95 uses the normal-approximation standard error of a quantile,
  sigma * sqrt(.95 * .05) / (phi(1.645) * sqrt(n)) = 2.113 * sigma / sqrt(n): a rough spread, not exact for skewed
  latency. Without a standard deviation (no `stdDuration`) the band rule decides and the note says so. Not verified
  against live NRDB: `stddev()` on `Transaction.duration`.
- Baseline control: the same pair of windows 1 or 7 days earlier (2 extra NRQL). A move that the control shows too
  (same direction, at least half the size) is a `warning`. Chosen automatically (1 day) when throughput shifted a lot.
  An explicit `same_window_7d_ago` reaching past `maxWindowDays` falls back to `same_window_1d_ago` (P8-46; `used` and
  `reason` name both, a note stays); with no fitting control it is skipped with a note. Not verified: holidays and weekly cycles (use
  `same_window_7d_ago`).

## Log tools (P8-23, live test run 2026-10-12)

- **Logs:** a busy entity (10-15 K lines/h, multi-KB JSON payloads) overran the response limit
  with the 1000-line message sample, so the sample is cut in NRQL (`substring(message, 0, 300) AS message`, 500 lines) and
  repeated once smaller (150 lines of 100 characters) on `RB_LIMIT_RESPONSE_TOO_LARGE`. Log level values seen include the
  Monolog/syslog names (`WARNING`, `NOTICE`, `CRITICAL`, `ALERT`, `EMERGENCY`); the tools accept those names. Structured
  logs often carry the text in `log` or `logged_message` and an empty `message`; `list_recent_logs` reads a fixed column list (P8-28, see below) and
  falls back to those fields, then to a short attribute summary. Log rows carry `messageId`, used as the tiebreaker for lines
  with the same millisecond (an equal-timestamp order is not stable between queries). `SINCE`/`UNTIL` take whole seconds, so
  the exact bounds are repeated on `timestamp` in the WHERE clause. **Unverified:** `substring()` with a bound variable length
  and the exact response size of `SELECT *` pages on very wide Log events.

- **Fixed column list (P8-28):** Log events can have hundreds of attributes, so `SELECT *` pages can pass
  `maxResponseBytes`. `list_recent_logs` selects `timestamp`, `level`, `severity`, `log.level`, `messageId`,
  `substring(x, 0, 500)` of `message`, `log` and `logged_message`, and `substring(x, 0, 60)` of five context attributes
  (`service.name`, `hostname`, `logger`, `request_id`, `trace.id`) for the `key=value` summary. Worst case is about 2.4 KB a
  row, so 101 rows stay near 250 KB against the 512 KB cap. **Unverified:** `substring()` on a non-string context
  attribute (assumed to return null, so numeric context is not summarised); attributes outside the list no longer appear in
  the summary.

## Error contracts (P8-27, live test run 2026-10-12)

- Polling `nrqlQueryProgress` with an id NerdGraph does not know returns a null container and an `INVALID_INPUT` error
  with the text "unknown error" (no NRQL involved). It is mapped to `RB_QUERY_NOT_FOUND`.
- `timeout` is sent with the async submit, but a fast NRDB answers within it even for very large scans, so a pending
  handle cannot be forced on live data; the pending path is covered by fixtures.
  P8-63: in `auto` mode `run_nrql` also polls up to 3 times (waiting min(10, retryAfter) s) before it returns the
  handle, so a live handle needs a query still running after the submit and three polls, on one account, with
  `cache: "bypass"` and a client without MCP Tasks. Recipe: [verification guide](dev/verification-guide.md).
- Event types with the `Public_` prefix and a few billing/audit types (`NrUsage`, `NrConsumption`, ...) are global:
  New Relic refuses to mix them with account data ("Global event types cannot be mixed with account data").
  The list in `tools/schema.ts` is a heuristic, not an API.
- Several statements in one NRQL string are not supported; NerdGraph reports it as a confusing "more than one SINCE".

## NerdGraph schema snapshot (P8-32, live test run 2026-10-12)
- No introspected schema was committed before this task (the P0-09 spike introspects at run time and keeps nothing).
  `pnpm nerdgraph:schema` now writes one: the standard `getIntrospectionQuery` without descriptions, gzipped, from the
  owner's User key (`RB_LIVE_API_KEY`, `RB_LIVE_REGION`).
- Document validity is checked offline with `graphql` `validate` (devDependency only). Header-gated features such as
  the aiIssues opt-in still appear in introspection, so the check cannot tell whether a header is needed.
- Not yet verified against the live endpoint: whether NerdGraph accepts the standard introspection query unchanged
  (the spike used a trimmed one). The first run by the owner confirms it; adjust `INTROSPECTION_QUERY` if not.

## Tool-list change signalling on stateless HTTP (P8-38, NEW-01, SDK 2.2.0 types, 2026-10-13)
- A client that connected before an upgrade keeps the `tools/list` it fetched. relic-bridge serves one MCP server per
  request (ADR-0005), so there is no long-lived session to push `notifications/tools/list_changed` to. `tools.listChanged`
  stays `false` on HTTP: advertising `true` would only make `subscriptions/listen` hold a stream that never delivers.
- 2026-07-28 does add cache hints to cacheable results (`tools/list` among them): `ttlMs` and `cacheScope`. The SDK
  fills them with `{ ttlMs: 0, cacheScope: 'private' }` unless `cacheHints` is configured, which already tells a
  2026-07-28 client to revalidate on every use. Nothing to change there; 2025-era responses never carry the fields.
  There is no tool-list version or ETag field.
- What does work: advertise output schemas that tolerate new fields. zod's output conversion emits
  `additionalProperties: false`, so a cached 0.7.0 schema rejected 0.8.0's `limits.callsUsed`. The advertised output
  schema now omits it (server-side validation still uses the strict zod schema). New *input* parameters stay invisible
  to a stale client; only a reconnect fixes that, so the upgrade docs say to reconnect.

- `aiIssues.issues` has no count or aggregate field (schema snapshot, P8-41): a window-wide `group_by` is computed by reading the
  window page by page (bounded, same filter and frozen window as the page query), not by one aggregate query. Past the bound or
  the request budget, `list_recent_issues` falls back to page-local counts and labels them `groupsScope: "page"`.
- P8-48 (NEW-09): a fallback to `groupsScope: "page"` now always carries `groupsNote` (structured and text): how many issues
  the page and the aborted scan covered, and why (more issues than the extra requests can read, the request budget, or a failed
  request). `limit` above one upstream page (the API returns 50 rows per request and takes no page size) is reported as
  `limitNote` ("limit 200 lowered to 50 (API page size)"), like run_nrql's "LIMIT n lowered to m" notes; the schema maximum
  stays 200 because a limit up to 200 is still valid on later pages of the same cursor chain.
- Not implemented, to verify live: one aggregate NRQL (`SELECT count(*) FROM NrAiIssue FACET conditionName SINCE ...`) could count
  a whole window in a single request. Unverified: this repo's docs and schema snapshot do not show which `NrAiIssue` attributes
  exist or whether its data matches `aiIssues` (state, scope filters, the account-scope rule T3 that drops a row touching a
  foreign account). Check with a live `run_nrql` probe before relying on it; no source beyond that was consulted.

## OTLP log attribute names in New Relic (P8-50, live export 2026-10-14)

- relic-bridge 0.9.0 exports log fields as OTLP LogRecord attributes named `log.tool`, `log.ms`, `log.code` (verified in
  the 0.9.0 source). In New Relic's `Log` data the same attributes appear as `tool`, `ms`, `code`, next to
  `message`, `severity.text`, `service.name`, `service.version`, `process.runtime.name` and `otel.library.*`.
- Cause: not determined. New Relic's OTLP logs page documents that LogRecord attributes map to attributes on the Log
  event and describes the precedence of the sources, but says nothing about stripping a `log.` prefix
  (https://docs.newrelic.com/docs/opentelemetry/best-practices/opentelemetry-best-practices-logs/). Treat the observed
  names as the contract for New Relic; other collectors keep the `log.` prefix.
- The 180 s `mcp request timed out` warnings (about 60/hour with 3 clients) were not tool calls (13 tool errors in 7
  days). In this server a standalone `GET` is answered 405 by the stateless SDK handler, so the cause is unconfirmed;
  the likely candidates are open-ended streams (`subscriptions/listen` on the 2026-07-28 era) or a client that
  disconnects without the stream being cancelled. P8-50 logs open-ended streams at info and exports `status`, `method`
  and `route` on access-log records, so the next investigation can be answered from New Relic. If warnings persist
  after upgrading, they are real (hung requests): facet them by `mcpMethod` in New Relic (exported since P8-50).

## OTLP service entity golden metrics (P8-51, 2026-10-14)

- Golden metrics of EXT-SERVICE with `instrumentation.provider: opentelemetry` are, in the entity definition,
  `rate(count(apm.service.transaction.duration), 1 minute)` (throughput),
  `sum(apm.service.error.count) * 100 / count(apm.service.transaction.duration)` (error rate) and
  `average(convert(apm.service.transaction.duration, unit OR 's', 'ms'))` (response time), all `FROM Metric`
  (newrelic/entity-definitions, `entity-types/ext-service/golden_metrics.yml`). This matches the live observation:
  throughput 0 and no response time because `apm.service.transaction.duration` had count 0.
- New Relic derives `apm.service.transaction.duration` and `apm.service.error.count` from OpenTelemetry **metrics**:
  `http.server.request.duration` (needs `http.request.method`; name `WebTransaction/server/${method} ${route}`),
  `http.server.duration` (old), `rpc.server.duration` (needs `rpc.system`; name
  `WebTransaction/server/${rpc.system}/${rpc.service}.${rpc.method}`, `unknown` when missing). The unit is copied from
  the source metric (`s`, `ms`, `ns`). Spans only drive `apm.service.transaction.overview` (segment breakdown) and, for
  span-based signals, entry spans (`span.kind = server OR consumer`)
  (https://docs.newrelic.com/docs/opentelemetry/get-started/apm-monitoring/opentelemetry-apm-ui/). Exporting only
  server-kind spans is therefore not enough; relic-bridge 0.9.0 had no such metric.
- Decision: export `rpc.server.duration` (histogram, ms, delta) with `rpc.system=jsonrpc`, `rpc.service=mcp`,
  `rpc.method=<tool or other>`, `error.type` on failure. It is honest for stdio and HTTP alike (the HTTP metric would
  claim an HTTP route that stdio does not have, and MCP carries several calls per HTTP request).
- Open question (verify live): the page lists a gRPC status code condition for the RPC error type, so a jsonrpc
  `error.type` may not increment `apm.service.error.count`. **Answered (negatively) by P8-59, see below.**
- Resource attributes: New Relic recommends `service.instance.id` (faceting) and `telemetry.sdk.language` (runtime UI);
  `telemetry.sdk.language`/`version` become entity tags
  (https://docs.newrelic.com/docs/opentelemetry/best-practices/opentelemetry-best-practices-resources/).
  Semconv requires `telemetry.sdk.name/language/version`; `nodejs` is the well-known Node value and `webjs` (Browser) is
  the nearest well-known JS value for Workers; custom values are allowed but New Relic's UI may not recognise them
  (https://opentelemetry.io/docs/specs/semconv/resource/#telemetry-sdk). `telemetry.sdk.name` is `relic-bridge`
  because the exporter is not the OpenTelemetry SDK.
- MCP semantic conventions (development status; moved to the open-telemetry/semantic-conventions-genai repository,
  `docs/gen-ai/mcp.md`): span name `{mcp.method.name} {target}` with target = `gen_ai.tool.name` for tool calls;
  `mcp.method.name` required; `gen_ai.tool.name` when a tool is involved; `gen_ai.operation.name=execute_tool` for tool
  calls; `error.type` on failure (`tool_error` for an `isError` result); `network.transport` `tcp`/`quic` for HTTP,
  `pipe` for stdio; `mcp.session.id` and `jsonrpc.request.id` are recommended but are ids, so they are not exported.
  `gen_ai.tool.call.arguments`/`result` are opt-in and never exported.
- Errors Inbox groups by span name, which is why `tools/call <tool>` makes groups distinct per tool.

## NRQL statements without FROM, subquery clauses, and redirect modes (P8-65, from documentation and workerd 2026-10-14)

- FROM-less statements: the NRQL reference says every query has `SELECT` and `FROM`, but `SHOW EVENT TYPES` "is used
  as the first clause in a query instead of `SELECT`" and lists every event type in the account; the `jparse()` example
  `WITH '…' AS jsonString SELECT jparse(jsonString)[userNames]` has no FROM either
  (https://docs.newrelic.com/docs/nrql/nrql-syntax-clauses-functions/). Under an event-type list both are refused.
- Subqueries: "The `TIMESERIES` and `COMPARE WITH` clauses, which cause queries to return multiple sets of results, are
  not supported in subqueries." A subquery's time range is the outer query's unless it sets its own `SINCE`/`UNTIL`
  (https://docs.newrelic.com/docs/nrql/using-nrql/subqueries-in-nrql/, Limits). relic-bridge refuses `COMPARE WITH`
  there and counts a subquery `SINCE` from now.
- Redirect modes: workerd accepts only `follow` and `manual`; `new Request(url, { redirect: 'error' })` throws
  `TypeError: Invalid redirect value, must be one of "follow" or "manual" ("error" won't be implemented since it does
  not make sense at the edge; use "manual" and check the response status code)` (measured in the Workers test pool,
  `apps/worker/test/redirect-modes.test.ts`), although the Request docs list `error`
  (https://developers.cloudflare.com/workers/runtime-apis/request/). Node's fetch (undici) supports all three. With
  `manual`, Node and workerd return the 3xx response itself; browsers return an `opaqueredirect` response (status 0).
## Errors Inbox groups and their TransactionError events (P8-57, 2026-10-14)

- `TransactionError` events have **no `error.group.guid`** (nor any `error.group.*`) attribute: 0 of about 1.5 K events
  in 6 hours on a PHP agent account, and the keyset has no such attribute. Filtering on it always returns nothing, which
  is why `trace_error(error_group_id)` found no traced occurrence before 0.9.2 (NEW-13). The trace id attribute on
  these events is `traceId`.
- The `eventsQuery` Errors Inbox returns for an APM group (`source: TransactionError`) is
  `FROM TransactionError SELECT * WHERE error.class LIKE '<class>' AND error.message LIKE '<message>'`: groups match
  their events on error class (the group `name`) and message (the group `message`), scoped to the group's
  `entityGuid`. Other sources seen live: `Span` (OpenTelemetry; matches on span `name` and `otel.status_description`)
  and `JavaScriptError` (browser; `errorClass` / `errorMessage`).
- Equality works on real data, including PHP class names with backslashes and messages with quotes: with the `nrql`
  template's escaping, `error.class = '<class>' AND error.message = '<message>'` on the group's entity counted exactly
  the group's occurrences in the window (183 of 183), the same as New Relic's LIKE form. `filter(latest(traceId),
  WHERE …)` is valid NRQL, so the exact match and a class-only fallback fit in one query.
- `trace_error` looks a group up with `errorsInbox.errorGroups(filter: { accountIds, ids })` (introspected `ids`
  field) and the call's `timeWindow`. **Not yet live-verified:** that `ids` matches the ids `list_error_groups`
  returns, and whether a group without occurrences in the window is still returned.

### Span-sourced groups (P8-77, live 2026-10-15)

- A Span group from an OpenTelemetry service lists as `source: Span`, `name` = the span name (`<span name>`), `message` =
  the span status description, and `eventsQuery` = `FROM Span SELECT * WHERE name = '<span name>' AND nr.categories NOT
  LIKE '%:ceg:%' AND otel.status_description = '<status description>'`. The group's `entityGuid` is the service entity.
- On `Span`, `entity.guid` filters to the service, and `trace.id` is the trace attribute (`traceId` on TransactionError).
  Equality on `name` + `otel.status_description` counted exactly the group's occurrences (2 of 2 in 7 days for a
  relic-bridge group); the `:ceg:` category filter is not needed. `trace_error` reads `latest(trace.id)` with the
  exact match and falls back to the latest errored span (status `ERROR`) of the same name and entity.

## OTLP service error rate: caller vs server errors (P8-59, live export 2026-10-14)

- Live evidence (relic-bridge 0.9.1, 24 h): `rpc.server.duration` data points carry `error.type`
  (`RB_LIMIT_QUERY`, `RB_QUERY_NOT_FOUND`) on failed calls and `apm.service.transaction.duration` is populated per
  `WebTransaction/server/jsonrpc/mcp.<tool>`, but `sum(apm.service.error.count)` is 0 and the entity's Error rate is 0.
  All 5 failed spans in the window (status ERROR) were caller errors (`RB_INPUT_INVALID`, `RB_QUERY_NOT_FOUND`,
  `RB_LIMIT_QUERY`), and each opened an unresolved Errors Inbox group. Side finding: on the synthesized metric,
  `WHERE entity.name = 'relic-bridge'` returned no rows although `FACET entity.name` shows that value; filter on
  `service.name` instead (the P8-51 guide query used `entity.name`).
- Cause: New Relic's mapping table for `apm.service.transaction.duration` derives the error column of
  `rpc.server.duration` (schema `OtelRpcServer1_20`) from `__rpc_error_status_code_or_null__`, "the string value of
  `rpc.grpc.status_code` if in set [2,4,12,13,14,15]"; `error.type` is read directly only for
  `http.server.request.duration` (`OtelHttpServer1_23`), and `http.server.duration` counts a status >= 500. The page's
  prose also names `rpc.server.call.duration` with `error.type` as counting, but no mapping table lists that metric, so
  it is not a documented source of `apm.service.transaction.duration`
  (https://docs.newrelic.com/docs/opentelemetry/get-started/apm-monitoring/opentelemetry-apm-ui/). Same page: a span is
  an error when its status is ERROR, and Errors Inbox names a group from the status description first.
- Semantic conventions: a span's status "MUST be left unset if the instrumented operation has ended without any
  errors", and whether a status is an error depends on context (the HTTP 404 example)
  (https://opentelemetry.io/docs/specs/semconv/general/recording-errors/); `error.type` on the RPC duration metric is
  required "if and only if the operation failed" and SHOULD match the span's
  (https://github.com/open-telemetry/semantic-conventions/blob/main/docs/rpc/rpc-metrics.md). gRPC server spans treat
  only UNKNOWN, DEADLINE_EXCEEDED, UNIMPLEMENTED, INTERNAL, UNAVAILABLE and DATA_LOSS as errors
  (https://github.com/open-telemetry/semantic-conventions/blob/main/docs/rpc/grpc.md): the set New Relic counts. The MCP
  server convention says error codes meaning the caller sent a request the receiver could not serve (`-32602 Invalid
  params`, also for an unknown tool) SHOULD NOT be considered errors, and for an `isError` result suggests
  `error.type=tool_error`, or generally a low-cardinality representation of the error
  (open-telemetry/semantic-conventions-genai, `docs/gen-ai/mcp.md`).
- Options considered: (a) set `rpc.grpc.status_code` on `rpc.server.duration` for server errors only (a documented
  deviation, `rpc.system` is `jsonrpc`): works for every mode including stdio and keeps per-tool transaction names.
  (b) export `http.server.request.duration` with `error.type` in HTTP modes: transactions collapse to one HTTP route
  (no per-tool names), double counting unless the RPC metric is dropped there, nothing for stdio. (c) export the newer
  `rpc.server.call.duration` (seconds) with `error.type`: current semconv, but New Relic documents no mapping for it.
- Decision: (a), with a fixed table per `RB_*` code (docs/guide/observability.md "Caller and server errors"). Caller
  errors get span status Unset and no `error.type`, keep `status=error` and `error.code` and gain `fault=caller`;
  server errors keep status ERROR and `error.type`, gain `fault=server`, and `rpc.server.duration` gains the integer
  `rpc.grpc.status_code` (13, 14, 4 or 2; not on spans). `error.type` stays the `RB_*` code rather than `tool_error`
  (the convention's "low-cardinality representation", and more useful). Revisit (c) if New Relic documents
  `rpc.server.call.duration` as a source.
- Not verified yet: that New Relic counts the integer `rpc.grpc.status_code` after a deploy (P8-59 live check).

## Access-log `mcpMethod = other` (P8-61, live export 2026-10-14)

- Live (0.9.1, 24 h): 5 `http request` records on `POST /p/:slug/mcp`, status 200 in 7-13 ms, had `mcpMethod = other`.
  They came in pairs a few ms before a client's pair of `subscriptions/listen` and its `tools/list`/`prompts/list`
  round, the shape of a 2026-07-28 client connecting. A JSON-RPC response or unparsable body has no method (no field),
  and batches are refused with 400, so `other` meant a method string outside the P8-50 pattern.
- The MCP 2026-07-28 schema (`schema/2026-07-28/schema.ts`, modelcontextprotocol/modelcontextprotocol) defines
  `ClientRequest` = `server/discover`, `completion/complete`, `prompts/get`, `prompts/list`, `resources/list`,
  `resources/templates/list`, `resources/read`, `subscriptions/listen`, `tools/call`, `tools/list`, and
  `ClientNotification` = `notifications/cancelled`; `server/discover` is "a request from the client asking the server
  to advertise its supported protocol versions, capabilities, and other metadata". `initialize`, `ping`,
  `logging/setLevel` (deprecated in favour of a per-request `_meta` log level) and `tasks/*` are not in that schema;
  the SDK (`@modelcontextprotocol/core` 2.2.0) still defines them for the 2025-11-25 era. `server/discover` was the only
  client-to-server method missing from the pattern, so P8-61 adds it; `sampling/createMessage`, `roots/list` and
  `elicitation/create` are server-to-client and never arrive as requests.

## Self-monitoring recipes (P8-52, live export 2026-10-14)

- All guide and dashboard NRQL ran against the 0.9.1 export through `run_nrql`. Typical numbers on the owner's server
  (24 h): 147 tool calls, p95 tool duration 5.8 s, about 2 NerdGraph calls and 44 KiB read per tool call, no refused
  requests in 7 days. One `RB_NERDGRAPH_ERROR` in 7 days: the kind of server error P8-59 makes count.
- `FACET mcpMethod` alone returned no rows for 333 `mcp request timed out` records in 24 h, all from 0.8.0 and 0.9.0
  (no `mcpMethod` attribute); `FACET service.version, mcpMethod` shows them with a null `mcpMethod`. A facet on a
  single attribute drops records that lack it. No timeouts on 0.9.1, which logs stream deadlines at info (P8-50).
- Gaps of several hours with no `http request` record are normal on a personal server, so an exporter-gap condition
  needs a long loss-of-signal window (the guide suggests 24 h); there is no heartbeat signal.
- The dashboard JSON follows NerdGraph's `DashboardInput` (`name`, `permissions` PRIVATE/PUBLIC_READ_ONLY/
  PUBLIC_READ_WRITE, `pages[].widgets[]` with `visualization.id`, `layout`, `rawConfiguration.nrqlQueries[].accountIds`)
  (https://docs.newrelic.com/docs/apis/nerdgraph/examples/nerdgraph-dashboards/). graphql 17 checks it against the schema
  snapshot with `validateInputValue` (`coerceInputValue` no longer takes an error callback in 17; it returns undefined).

## Wrangler provisioning and the D1 binding by name (P8-81, Wrangler 4.144.0 source and docs, 2026-10-15)

Sources: the pinned Wrangler's bundled source (`apps/worker/node_modules/wrangler/wrangler-dist/cli.js`, 4.144.0:
`provisionBindings`, `D1Handler`, `getRemoteConfigDiff`, `isNonDestructive`, `constructWranglerConfig`), the
[automatic provisioning changelog](https://developers.cloudflare.com/changelog/post/2025-10-24-automatic-resource-provisioning/),
the [remote config diff changelog](https://developers.cloudflare.com/changelog/post/2025-11-21-wrangler-deploy-remote-config-management/),
the [D1 get-database API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/get/) (its
`database_id` path parameter takes a UUID or a name) and a deploy report following the Cloudflare guide (Path A).
Not re-measured on an account by the maintainers.

- **Ids are written back only in an interactive terminal.** After provisioning, Wrangler patches the config file only
  when `!isNonInteractiveOrCI()` (a TTY and not CI); otherwise it says nothing and deploys. `pnpm cf:setup` runs Wrangler with piped stdio, so it never wrote the
  `database_id`; that is why the report found `wrangler.local.jsonc` without one. The changelog's "IDs will be
  automatically written back" holds for a person running `wrangler deploy` in a terminal. This corrects §11 and §14.
- **How a binding without an id resolves.** For a D1 binding with a `database_name` and no `database_id`, `wrangler
  deploy` (1) reads the Worker's current settings; if it already has a `DB` D1 binding whose database has that name, the
  binding is sent as **inherited** (shown as `inherited` in the bindings table) and keeps pointing at the same database;
  (2) otherwise it looks the name up (`GET /accounts/{id}/d1/database/{name}`) and binds the database it finds;
  (3) only when no database has that name does it create one. Deleting `wrangler.local.jsonc` therefore does **not**
  create a new database: the fresh copy binds the existing one by name.
- **Same name.** The D1 API addresses a database by UUID or by name in the same path parameter, so a name identifies at
  most one database per account for this lookup. The risk is the other way round: on a first deploy, an existing
  database that happens to be called `relic-bridge` (another project's) is **adopted**, not replaced. A Worker
  named with `--name` uses its own database name, which avoids a clash between relic-bridge Workers.
- **The "remote configuration differs" message.** When the API reports the Worker's last change as made outside
  Wrangler (`last_deployed_from: "dash"`), `wrangler deploy` downloads the remote configuration and diffs it against the
  local one. The remote D1 entry is rebuilt as `{ binding, database_id }` (no name); a local entry with only
  `database_name` becomes `- database_id` / `+ database_name`. A removal or change counts as destructive, so Wrangler
  prints the diff and "Uploading the Worker will override the remote configuration with your local one", then asks
  (non-interactive runs take the default and continue). A diff with additions only is non-destructive and Wrangler
  deploys without the message. With both `database_name` and `database_id` locally, the D1 entry differs only by an
  added `database_name`, so it no longer triggers the message; any remaining diff is a real one.
- **`wrangler d1 list --json`** prints the account's databases as a JSON array of objects with `uuid` and `name` (plus
  version, sizes and dates). `pnpm cf:setup` uses it after the deploy to record the `database_id` in the local copy.

## Zone security settings in front of a Worker custom domain (P8-83, from documentation 2026-10-15)

Sources: [Browser Integrity Check](https://developers.cloudflare.com/waf/tools/browser-integrity-check/),
[skip options](https://developers.cloudflare.com/waf/custom-rules/skip/options/),
[Skip action](https://developers.cloudflare.com/waf/custom-rules/skip/),
[Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/),
[feature interoperability](https://developers.cloudflare.com/waf/feature-interoperability/),
[rules language functions](https://developers.cloudflare.com/ruleset-engine/rules-language/functions/), and a deploy
report (a Python client with its default User-Agent got error 1010 on `/p/<slug>/mcp`; curl and a custom User-Agent
did not). The skip rule itself was not run on a zone by the maintainers.

- **Browser Integrity Check** (on by default) denies requests with headers commonly abused by spammers and challenges
  clients with no or a non-standard User-Agent; error 1010 is its "banned based on your browser's signature" page. It can
  be turned off for the zone (Security > Settings) or per request with a custom rule's Skip action (product `bic`) or a
  configuration rule.
- **Skip products** (dashboard: the Skip action's component list; API `action_parameters.products`): `zoneLockdown`,
  `uaBlock`, `bic`, `hot`, `securityLevel`, `rateLimit`, `waf`. **Skip phases** (`http_ratelimit`, `http_request_sbfm`,
  `http_request_firewall_managed`) cover rate limiting rules, Super Bot Fight Mode and managed rules; skipping a phase
  does not skip the products above.
- **Bot Fight Mode** (Free plan) runs outside the Ruleset Engine: Skip, Bypass and Allow rules have no effect on it. The
  only options are turning it off or Super Bot Fight Mode (Pro and above), which a Skip rule can bypass.
- Custom rules: dashboard path Security > Security rules > Create rule > Custom rules; rules run in order, so a skip
  rule goes first. `starts_with()` and `ends_with()` must be written as function calls in an expression.

## One-time codes in URL fragments (P8-86, from specifications 2026-10-15)

- A URL's fragment is not part of the HTTP request: browsers strip it before sending, so server, proxy and platform
  request logs never record it (the HTTP request target has no fragment: RFC 9112 §3.2, RFC 3986 §3.5).
- The `Referer` header never carries a fragment: the referrer is serialized with the fragment removed (Referrer Policy
  §8.4 "strip url for use as a referrer"), whatever the policy.
- `Referrer-Policy: no-referrer` also makes browsers send `Origin: null` on a form POST (Fetch "append a request
  `Origin` header"), which a same-origin check must refuse; `same-origin` sends the real `Origin` to this server and no
  referrer elsewhere.
- CSP `form-action` applies to the redirects that follow a form submission (CSP Level 3 §6.4.1 and browser behaviour),
  so a page with `form-action 'self'` cannot post a form whose answer redirects to another origin (an IdP). A plain link
  navigation is not governed by `form-action`.
- `history.replaceState(null, '', path)` replaces the current session-history entry's URL without a navigation (HTML
  "URL and history update steps"), removing the fragment from the address bar and the back/forward list.

## Syntax-checking widget NRQL without a dashboard (P8-91)

- NerdGraph has no parse-only or explain mode for NRQL: `actor.account.nrql` always runs the query. A syntax error comes
  back as an error on the `nrql` field (`NRQL Syntax Error: ...`, class `INVALID_INPUT`), before any scan, so the cheapest
  check is the query itself with a short window and `LIMIT 1`. `create_dashboard` `dry_run` therefore sends each widget
  query with its top-level `SINCE` replaced by `SINCE 5 minutes ago`, `UNTIL` removed and `LIMIT` set to 1 (appended when
  absent), one synchronous NRQL per widget query, capped at 10 and paid from the request budget. A query without `SINCE`
  keeps New Relic's default window (the last hour), since inserting a `SINCE` safely after `COMPARE WITH` needs a parser.
- Errors Inbox `eventsQuery` is New Relic's own text and `list_error_groups` only passes it through; it is never run
  (T4). New Relic normalises group messages with placeholders such as `<NUMBER>` and `<UUID>`; `trace_error` turns each
  into `%` and matches with `LIKE` (a template value). Checked live on 2026-10-16 against 100 error groups: the only
  placeholders seen were `<NUMBER>` and `<HEX>`, both matched by `<[A-Z][A-Z0-9_]*>` (P8-98).
- The change-tracking search filter has no entity argument that was verified; `list_change_events(entity_guid)` reads the
  account feed (`changeTrackingSearch`) in the window and keeps the events whose `entity.guid` equals the entity.


## Log level of OTLP logs, and NRQL without coalesce() (P8-105, live sandbox 2026-10-16)

- Logs sent over OTLP (`newrelic.source: api.logs.otlp`) carry `severity.text` (`INFO`, `WARN`) and `severity.number`,
  and none of `level`, `severity` or `log.level`. `FACET level` puts every such line in one null facet.
- NRQL has no `coalesce()` (`Unknown function coalesce()`, NRDB:1102004). `FACET if(a IS NOT NULL, a, if(b IS NOT NULL,
  b, ...))` works with nested `if()`, also for attributes that do not exist in the account; `FACET a, b` gives a facet
  array with a null in the missing position, which cannot be merged without reading every row. The level count uses the
  nested `if()` over `level`, `severity`, `log.level`, `severity.text` (first one present wins); the level filter is an
  `OR` of `IN` over the same four columns.
- A FACET query's `totalResult.lines` is the unfaceted count, used as the total. Mapping `severity.number` to a name
  when `severity.text` is absent is not done.

## Claude Code plugin versions (P8-120, from documentation 2026-10-28)

- Claude Code computes a plugin's version from `plugin.json` first, then the marketplace entry. When both set
  `version`, `plugin.json` wins without warning and `claude plugin validate` reports the mismatch.
  ([marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference),
  [host a marketplace](https://code.claude.com/docs/en/plugins/host-marketplace))
- An install from a git-hosted marketplace stays on its cached copy until that version string changes; omitting
  `version` everywhere tracks commits instead. A plugin loaded in place from a marketplace added by local path always
  loads the current files, whatever the version says.
- relic-bridge keeps `version` only in `plugins/relic-bridge/.claude-plugin/plugin.json`, set by
  `node scripts/release.ts sync-version` to the npm package version, so every release reaches plugin users.

## Agent Plugins 1.0.0 (P8-122, from the specification 2026-11-27)

Source: <https://agent-plugins.org/specification>, schemas
<https://agent-plugins.org/schemas/1.0.0/plugin.schema.json> and <https://agent-plugins.org/schemas/1.0.0/mcp.schema.json>.

- The manifest is `plugin.json` at the plugin root; `$schema` (the 1.0.0 URL above, a `const`) and `name`
  (lowercase letters, digits, `.` and `-`, starting and ending with a letter or digit, no `--` or
  `..`, at most 64 characters) are required. Optional: `version`,
  `description`, `author` (`name`, `email`, `url` only), `homepage`, `repository` (a string), `license`, `keywords`,
  `extensions` (reverse-domain namespaces). The schema is closed (`additionalProperties: false`).
- v1 has two component types, skills and MCP servers, both at fixed locations that the manifest cannot change. Skills:
  each immediate child of `skills/` with a regular file `SKILL.md` (agentskills.io format; `name` must match the
  directory). MCP: `mcp.json` at the root ("MUST NOT be declared inline in `plugin.json`"), whose `$schema` version
  must match `plugin.json`'s. Commands, hooks and agents are not part of v1.
- stdio servers: `type`, `command` (a bare name such as `npx`, or `./…`), `args`, `env`, `cwd`. Only `${PLUGIN_ROOT}` and
  `${PLUGIN_DATA}` are expanded; any other `${…}` stays literal. `env` overlays the client's base environment, which the
  client may inherit or sanitize. `env` and `headers` are visible package data and must not hold secrets; credentials
  are client-managed and v1 has no field to declare them.
- Symlinks may resolve inside the plugin root; anything resolving outside it is rejected. No validator CLI is named.


## Renovate on the Mend-hosted app and changesets (P8-130, from documentation 2026-12-17)

- `postUpgradeTasks` (commands Renovate runs before committing, e.g. to write a changeset) run only when the command
  matches the global-only `allowedCommands`. The Mend-hosted app does not allow arbitrary commands; paying Mend plans can
  set `RENOVATE_ALLOWED_COMMANDS` per repository or organization. On this repository's plan Renovate cannot add a
  changeset to its pull requests. Sources: https://docs.renovatebot.com/configuration-options/#postupgradetasks,
  https://docs.renovatebot.com/mend-hosted/faq/
- A workflow cannot add the changeset either: a push with `GITHUB_TOKEN` starts no workflows, so the required checks
  never run on the new head, and Renovate stops rebasing a branch that someone else changed. The release workflow
  detects the shipped dependency changes instead (`docs/dev/releasing.md`, P8-130).
