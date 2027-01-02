---
"relic-bridge": minor
---

Security: an open project folder could run its own program with your New Relic key. An MCP client starts a stdio server
in the project, and `npx` runs what that folder brings along (`node_modules/.bin`, `.npmrc`). The Claude Code and Agent
Plugins now start a launcher that leaves the project folder first, with the version pinned. The guides start the installed
program.

**Change the entries you wrote yourself; nothing does it for you.** Run `npm install -g relic-bridge`, then in the entry
set the command to `relic-bridge` and remove `-y` and `relic-bridge` from the arguments (keep `--project`, `--config` and
`env`). In Claude Code: `claude mcp remove relic`, then add it again ending in `-- relic-bridge`. Only Claude Desktop, which
has no open project, may keep `npx` (for `mcp-remote`). `relic-bridge doctor --client-configs` now warns about npx entries.
If your key could have been read by a project you do not trust, revoke it in New Relic and create a new one.
