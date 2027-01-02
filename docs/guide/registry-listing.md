# Registry listing and tool discovery

MCP registries, inspectors and some clients want to see a server's tools **before** anyone signs in. relic-bridge
supports that without weakening access: what can be listed is only the static list of read-only tool definitions, the
same for everyone; running a tool always needs a credential.

## Local (stdio): setup mode

`relic-bridge` with no configuration at all (no `NEW_RELIC_API_KEY`, no `NEW_RELIC_ACCOUNT_ID`, no `--config` /
`RB_CONFIG`; empty values and `${VAR}` references the client did not expand count as not set) starts in setup mode:

- `initialize` and `tools/list` work and list the read-only tools with their real schemas;
- every tool call (and a resource read that needs New Relic) answers
  `RB_AUTH_UNAUTHORIZED: relic-bridge is not configured yet …` with a hint naming the variables to set;
- stderr says `setup mode`; nothing is sent to New Relic (there is no key).

A partial configuration (a key without an account id, a key that isn't a User key, a broken YAML file) still stops the
server with its own error, so a mistake is not hidden behind setup mode.

A client that builds an entry from the MCP Registry may start it with `npx`. Change it to the installed program
([quickstart](quickstart-local.md#install)): npx runs what the open project folder brings along, with your key.

## Self-hosted server: `RB_PUBLIC_TOOL_CATALOG` (off by default)

By default every request to `/p/<project>/mcp` needs a token, and every refusal is the same `401`. With
`RB_PUBLIC_TOOL_CATALOG=on` (Node `serve` and the Worker):

| Request without an `Authorization` header | Answer |
|---|---|
| `POST /p/<anything>/mcp` with `initialize`, `notifications/initialized`, `server/discover`, `ping` or `tools/list` | The static read-only tool list. The same bytes for every project URL, whether the project exists or not. |
| Anything else: `tools/call`, `resources/*`, `prompts/*`, `tasks/*`, `subscriptions/listen`, batches, `GET`, `DELETE` | The usual `401` (with the OAuth `resource_metadata` challenge when OAuth is on). |
| `GET /.well-known/relic-bridge/tools.json` | The same list as a JSON document (`name`, `version`, `note`, `tools`). |

A request that sends an `Authorization` header always takes the normal path: a valid token lists the tools of its
grant, an invalid one gets the `401`. The public list never includes write tools (even with `RB_WRITE_TOOLS=on`), never
names a project, grant or account, and is answered before the project is looked up, so it can't be used to find out
which projects exist. Unauthenticated requests count against the per-IP rate limit.

Trade-off: a client that starts sign-in only when `initialize` is refused will show the tools first and ask to sign in
at the first tool call. Leave the setting off if your clients behave better with a `401` up front.

## MCP Registry metadata (`server.json`)

The repository root holds [`server.json`](../../server.json) for the
[official MCP Registry](https://github.com/modelcontextprotocol/registry) (schema `2025-12-11`): the npm package
`relic-bridge` over stdio, with its environment variables (`NEW_RELIC_API_KEY` marked secret). The npm package carries
the matching `mcpName` (`io.github.mhidalgo-lab/relic-bridge`), which the registry checks to verify the namespace.
`node scripts/release.ts sync-version` keeps its versions equal to the CLI package's, and `pnpm lint` checks it.

There is no `remotes` entry: every self-hosted deployment has its own URL.

Each release lists its version automatically: the release workflow's `registry` job publishes `server.json` with
`mcp-publisher login github-oidc` (GitHub Actions OIDC, no token) once the version is live on npm, and a rerun finds the
version already listed and publishes nothing ([releasing](../dev/releasing.md#flow)). Check the
listing: `curl "https://registry.modelcontextprotocol.io/v0/servers?search=relic-bridge"`.

### Manual fallback

Only when the job cannot run (for a version that must be listed by hand). After the npm release, from the repository
root at the release tag:

1. Sign in as an **Owner** of the `mhidalgo-lab` organization with a personal access token:
   `mcp-publisher login github --token <token>`, typed in your own terminal (never in a chat or a file). Classic token:
   the `read:org` scope only; fine-grained token: resource owner `mhidalgo-lab`, *Organization permissions → Members →
   Read-only*, no repository access. Revoke it afterwards.
2. `mcp-publisher validate`, then `mcp-publisher publish`.
3. Check the listing: `curl "https://registry.modelcontextprotocol.io/v0/servers?search=relic-bridge"`.

The plain `mcp-publisher login github` (browser) is **not enough**: it cannot read organization roles, so it grants only
`io.github.<your-user>/*` and the publish of `io.github.mhidalgo-lab/relic-bridge` is refused
([RESEARCH §30](../RESEARCH.md)).
Do not rename the server to the personal namespace instead: `mcpName` in the published npm package fixes the name.
