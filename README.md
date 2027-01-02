# relic-bridge

> **Status: alpha (pre-1.0).** Phases 1-7 (local stdio, self-hosted HTTP, Cloudflare Worker, sign-in and admin
> panel, OAuth, more tools, power features) shipped in 0.7.0; later releases fix what live verification runs against
> real New Relic accounts found and add the Phase 8 hardening. The current version is on the npm badge below and in the
> [CHANGELOG](apps/cli/CHANGELOG.md). Each release is on [npm](https://www.npmjs.com/package/relic-bridge) (with
> provenance), as a [GitHub Release](https://github.com/mhidalgo-lab/relic-bridge/releases) and as the signed
> `ghcr.io/mhidalgo-lab/relic-bridge` image. Phase 8 (hardening and launch) is in progress toward v1.0. OAuth is
> implemented and documented for claude.ai and Claude mobile, but has **not** been verified with the real apps
> ([compatibility](docs/reference/client-compatibility.md)).

[![npm](https://img.shields.io/npm/v/relic-bridge)](https://www.npmjs.com/package/relic-bridge)
[![CI](https://github.com/mhidalgo-lab/relic-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/mhidalgo-lab/relic-bridge/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/mhidalgo-lab/relic-bridge/badge)](https://scorecard.dev/viewer/?uri=github.com/mhidalgo-lab/relic-bridge)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/15490/badge)](https://www.bestpractices.dev/projects/15490)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/mhidalgo-lab/relic-bridge)](https://m8ven.ai/mcp/mhidalgo-lab/relic-bridge?s=readme)
[![Relic Bridge MCP on mcprush](https://mcprush.com/badge/relic-bridge-mcp/score.svg)](https://mcprush.com/to/relic-bridge-mcp?ref=badge)

An open-source [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI agents (Claude Code,
Claude Desktop, claude.ai, Claude mobile, Cursor, VS Code, …) query **New Relic** through the **NerdGraph** API using
only a **User API key** — no account-level MCP enablement required.

**Features:**

**Local stdio:**

- **Local stdio** (`npm install -g`): your MCP client starts the server; one connection from env vars, or one project per
  process from a YAML file.
- **Secure by default:** read-only tools, query limits, redacted logs, documented [threat model](docs/THREAT_MODEL.md).
  The key is read from the environment (`${VAR}` references in YAML) and is never a tool argument.

**Self-hosted HTTP ([multi-device guide](docs/guide/multi-device.md)):**

- `relic-bridge serve`: a Node / [Docker](docs/guide/self-hosting.md#docker) HTTP server (SQLite) that your devices
  reach over TLS, with several projects at their own URLs (`/p/{slug}/mcp`).
- **One token per device** (`rb_live_…`), revocable individually; per-grant tool and account allowlists, query limits,
  rate limits and expiry ([access model](docs/guide/access-model.md)).
- New Relic keys stored **encrypted** (master key you hold, with rotation); bring-your-own-key for teams; an
  [audit log](docs/guide/audit-log.md) (90 days by default).
- A [management CLI](docs/reference/cli.md) and an [admin API](docs/reference/admin-api.md), plus an optional
  [pass-through mode](docs/guide/self-hosting.md#pass-through-mode) where callers bring their own key.

**Cloudflare:**

- A Cloudflare Worker deployment on D1, one setup command or a Deploy button
  ([guide](docs/guide/cloudflare-deploy.md), [limits and costs](docs/guide/cloudflare-limits.md)). The guide has not yet
  been validated on a clean Cloudflare account.

**Sign-in and admin panel ([admin guide](docs/guide/admin-guide.md)):**

- **Sign in** with Google, GitHub, Cloudflare Access or any OpenID Connect provider, with deny-by-default allow-lists,
  optional auto-provisioning, and a one-time setup link for the first owner ([identity providers](docs/guide/identity-providers.md)).
- **Sessions, roles and CSRF** (owner, admin, member) for the admin API and the panel ([admin access](docs/guide/admin-access.md)).
- An **admin panel** (`/admin`, works on a phone, no JavaScript needed): New Relic keys, projects, grants, device tokens,
  users, an audit viewer with CSV export, usage statistics, a connect page with client snippets, and "My access" for
  members, who bring their own keys ([panel guide](docs/guide/admin-panel.md)).
- Contributor checks: a Playwright browser run (`pnpm test:e2e`) and an OWASP ZAP baseline scan (`pnpm scan:zap`).

**OAuth for claude.ai and your phone ([phone guide](docs/guide/oauth-phone.md)):**

- **OAuth 2.1** (`RB_OAUTH=on`): claude.ai on the web and the Claude mobile apps connect to `/p/{slug}/mcp` without a
  token. Discovery, client metadata documents and dynamic registration, a consent screen where you choose the grant,
  one-hour access tokens with rotating refresh tokens, and per-device **Disconnect** plus an owner's OAuth apps list
  ([OAuth guide](docs/guide/oauth.md), [how it works](docs/guide/oauth-how-it-works.md)).
- The split for several devices: laptops use a device token each, the phone uses OAuth.
- Tested with SDK clients shaped like the real ones; the real claude.ai and mobile apps are still to be checked
  ([client compatibility](docs/reference/client-compatibility.md)).

**Tools and power features:**

- **41 tools** ([reference](docs/reference/tools.md)): NRQL, entities, golden metrics, alerts and issues, errors,
  deployments, transactions, logs, synthetics, dashboards, and one-call reports such as `entity_health` and
  `dependency_health`; plus MCP [prompts](docs/reference/prompts.md) and [resources](docs/reference/resources.md).
- **Opt-in write tools** (change events, acknowledging and closing issues, dashboards), off unless a grant enables them
  and approved per call by default.
- [Query limits](docs/guide/query-limits.md), a [query cache](docs/guide/query-cache.md),
  [charts (MCP Apps)](docs/guide/charts.md), long-running reports as MCP Tasks, `doctor`, config import/export, an
  OS keychain, per-grant quotas, the [Claude Code plugin](docs/guide/claude-code-plugin.md) and optional
  [self-monitoring with OpenTelemetry](docs/guide/observability.md).

**Planned for 1.0 (Phase 8)** (see the [roadmap](docs/ROADMAP.md)): final threat model and an external security
review, performance and cost checks, a documentation site, a support policy and the launch.

## Install

Node.js 24.11 or later and a New Relic **User** API key. The simplest setup is a local stdio server that your MCP
client starts (the same CLI also offers `serve` for self-hosting, management commands, an OS keychain and `doctor`).
Install the program once and let the client start `relic-bridge`, not `npx`: a client starts the server in the open
project, and npx runs what that folder brings along (`node_modules/.bin`, `.npmrc`), with your key.

```sh
npm install -g relic-bridge
claude mcp add relic \
  --env NEW_RELIC_API_KEY=<your User key> \
  --env NEW_RELIC_ACCOUNT_ID=1234567 \
  --env NEW_RELIC_REGION=US \
  -- relic-bridge
```

Other clients and the multi-project YAML mode: [local quickstart](docs/guide/quickstart-local.md). Releases are
published from GitHub Actions with npm provenance; each [GitHub Release](https://github.com/mhidalgo-lab/relic-bridge/releases)
carries the tarball, an SBOM and checksums with build attestations ([how to verify](docs/guide/verify-release.md)). Changes: [CHANGELOG](apps/cli/CHANGELOG.md).

**For agents:** [AGENTS.md](AGENTS.md) explains how to use relic-bridge from an agent. Manifests: [`server.json`](server.json)
(MCP Registry), [`plugin.json`](plugin.json) and [`mcp.json`](mcp.json) ([Agent Plugins](https://agent-plugins.org/specification),
skills in [`skills/`](skills/)), and the Claude Code plugin
([`plugins/relic-bridge/.claude-plugin/plugin.json`](plugins/relic-bridge/.claude-plugin/plugin.json), marketplace
[`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json)): `/plugin marketplace add mhidalgo-lab/relic-bridge`,
then `/plugin install relic-bridge@relic-bridge`.

## Documentation

The same pages are published as a searchable site at <https://mhidalgo-lab.github.io/relic-bridge/> (built from
`docs/` by `site/`; `pnpm docs:check` builds it locally and checks every link). The links below go to the Markdown.

- **Get started:** [local quickstart](docs/guide/quickstart-local.md) · [client setup](docs/guide/clients.md) ·
  [Claude Code plugin](docs/guide/claude-code-plugin.md) · [configuration](docs/guide/configuration.md) ·
  [migrating a config](docs/guide/migrating-config.md) · [troubleshooting](docs/guide/troubleshooting.md)
- **Deploy:** [self-hosting](docs/guide/self-hosting.md) · [deploy to Cloudflare](docs/guide/cloudflare-deploy.md) ·
  [Cloudflare limits and costs](docs/guide/cloudflare-limits.md) · [multi-device setup](docs/guide/multi-device.md) ·
  [verify a release](docs/guide/verify-release.md) · [registry listing](docs/guide/registry-listing.md) ·
  [upgrading](docs/guide/upgrading.md) · [versioning and support policy](docs/guide/versioning.md)
- **Access and admin:** [admin guide](docs/guide/admin-guide.md) · [admin panel](docs/guide/admin-panel.md) ·
  [admin access](docs/guide/admin-access.md) · [sign-in providers](docs/guide/identity-providers.md) ·
  [access model](docs/guide/access-model.md) · [secrets](docs/guide/secrets.md) · [audit log](docs/guide/audit-log.md) ·
  [security basics](docs/guide/security-basics.md)
- **OAuth:** [use it from your phone and claude.ai](docs/guide/oauth-phone.md) · [OAuth settings](docs/guide/oauth.md) ·
  [how OAuth works](docs/guide/oauth-how-it-works.md) · [client compatibility](docs/reference/client-compatibility.md)
- **Using the tools:** [query limits](docs/guide/query-limits.md) · [query cache](docs/guide/query-cache.md) ·
  [output formats](docs/guide/output-formats.md) · [charts (MCP Apps)](docs/guide/charts.md) ·
  [self-monitoring (OpenTelemetry)](docs/guide/observability.md)
- **Reference:** [tools](docs/reference/tools.md) · [prompts](docs/reference/prompts.md) ·
  [resources](docs/reference/resources.md) · [CLI](docs/reference/cli.md) · [admin API](docs/reference/admin-api.md)
- [Roadmap & task index](docs/ROADMAP.md)
- [Architecture](docs/ARCHITECTURE.md) · [Decisions (ADRs)](docs/adr/) · [Research & platform limits](docs/RESEARCH.md)
- [Threat model](docs/THREAT_MODEL.md)
- [How we track work](docs/tasks/README.md) · [Agent instructions](AGENTS.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Development

```sh
corepack enable && pnpm install      # Node 25+: npm install --global corepack first
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Disclaimer

relic-bridge is an unofficial, community project. It is not affiliated with, endorsed by, or supported by
New Relic, Inc. New Relic and NerdGraph are trademarks of New Relic, Inc.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).

Author: Matias Hidalgo ([agent page](https://mhidalgo.ar/developers/)).
