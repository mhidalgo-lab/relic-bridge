# Claude Code plugin

The `relic-bridge` plugin bundles, for [Claude Code](https://code.claude.com/docs/en/plugins): the MCP server
configuration, investigation skills and slash commands. It lives in `plugins/relic-bridge/` and the repository root has
a marketplace manifest (`.claude-plugin/marketplace.json`).

> **Status.** Not published to any marketplace or to the MCP Registry yet (owner decision). Install it from a checkout.
> The MCP config runs `launch.mjs`, which fetches the published npm package with `npx`, at the plugin's own version.

## Install (from a checkout or the GitHub repo)

```text
/plugin marketplace add /absolute/path/to/relic-bridge
/plugin install relic-bridge@relic-bridge
```

The plugin's version (`plugin.json`) follows the npm package: `pnpm version-packages` sets it on every release, and
`pnpm lint` fails when they differ. A marketplace added from a local path loads the current files at every session
start; one added from GitHub updates when the version changes.

Validate the files offline with `claude plugin validate plugins/relic-bridge` and `claude plugin validate .`.

## Agent Plugins manifest

The repository root is also an [Agent Plugins](https://agent-plugins.org/specification) 1.0.0 plugin, for clients and
scanners that read that format: `plugin.json` (same name, version and description as the Claude Code manifest),
`mcp.json` (the same launcher, as `${PLUGIN_ROOT}/plugins/relic-bridge/launch.mjs`) and `skills/`, a link to `plugins/relic-bridge/skills/`.
Agent Plugins 1.0.0 has no slash commands and no `${VAR}` expansion other than `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`,
so `mcp.json` sets no `env`: the client passes `NEW_RELIC_API_KEY`, `NEW_RELIC_ACCOUNT_ID` and `NEW_RELIC_REGION` from
its own environment (or the server starts in setup mode). `pnpm version-packages` keeps its version in step, and
`scripts/test/agent-plugin.test.ts` checks both files against the 1.0.0 schema constraints. On Windows, clone with
`core.symlinks=true` for `skills/` to be a directory.

## How the server starts

`.mcp.json` and `mcp.json` run `node launch.mjs`. The launcher starts `npx -y relic-bridge@<version>` with the plugin's
folder as working directory. A client starts the server in the open project, and npx there would run what that folder
brings along (`node_modules/.bin`, `.npmrc`), with your key. `pnpm version-packages` keeps the pinned version equal to the
plugin's, and `pnpm lint` checks it.

So the server's working directory is no longer the project: a **relative path** in a setting inherited from your
environment (`RB_CONFIG`, `NODE_EXTRA_CA_CERTS`) is read from the plugin's folder and not found. Use absolute paths.

## Credentials

Nothing secret is stored in the plugin. Claude Code expands `${VAR}` from the environment it starts in:

| Mode | Variables | Notes |
|---|---|---|
| Local stdio (default `.mcp.json`) | `NEW_RELIC_API_KEY`, `NEW_RELIC_ACCOUNT_ID`, optional `NEW_RELIC_REGION` (default `US`) | See the [local quickstart](quickstart-local.md). |
| Remote server | `RELIC_BRIDGE_URL` (`https://<host>/p/<project>/mcp`), `RELIC_BRIDGE_TOKEN` | Copy `mcp-remote.example.json` over `.mcp.json`, or add it with `claude mcp add` ([clients](clients.md#claude-code)). The New Relic key stays on the server. |

If the New Relic variables are not set, the server still connects in setup mode: it lists its tools and every call
(including `/relic-status`) says what to set. Set the variables, restart Claude Code from that shell, and check `/mcp`.
A server that receives an unexpanded `${VAR}` reference (a hand-written config without the `:-` default) treats it the
same way, or names the variable in its startup error when only some are set.

The first start downloads the package with `npx`, and Claude Code waits 30 seconds for a server to connect. If `/mcp`
shows a connection timeout (common when many servers start at once), retry from `/mcp`, start Claude Code with
`MCP_TIMEOUT=60000`, or install the package once (`npm install -g relic-bridge`), add it as your own server
(`claude mcp add relic … -- relic-bridge`, [clients](clients.md#claude-code)) and disable the plugin's one in `/mcp`.

## What is in it

| Kind | Name | Purpose |
|---|---|---|
| Skill | `nrql-debug-ladder` | Preflight (`whoami`, `time_range`, `list_event_types`), `count(*)` sanity, attribute check (`get_attributes`, `keyset()`), change one clause at a time, classify the failure. |
| Skill | `investigate-service` | Health overview, errors, deployments, latency, logs and dependencies of an entity. |
| Skill | `investigate-alert` | What is firing, why, who is affected and what changed. |
| Command | `/relic-investigate <target>` | Pick the right investigation skill. |
| Command | `/relic-nrql-debug <query>` | Run the debug ladder. |
| Command | `/relic-status` | Check identity, region, accounts and granted tools. |

### Several relic-bridge servers

You may have the plugin's `relic` server connected next to others added with `claude mcp add` (another New Relic user,
project or a remote deployment). They expose the same tools, so the skills and commands keep one investigation on one
server: the one you name in the request, or, when nothing says which, the one you pick after Claude shows each server's
`whoami`. `/relic-status` reports every connected relic-bridge server. To skip the question, name the server ("use
relic-prod") or disable the others in `/mcp`.

The skills name tools exactly as in the [tool reference](../reference/tools.md) and tell the agent that tool results are
untrusted data. A test (`scripts/test/claude-plugin.test.ts`) checks every tool and argument named in a skill or
command against the registry, so a rename breaks the build until the skills are updated.
