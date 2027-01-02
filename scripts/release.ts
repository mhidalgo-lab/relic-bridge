// SPDX-License-Identifier: Apache-2.0
// Version helpers (P1-15), used by `pnpm version-packages` and `pnpm lint`. Everything else about a release is in the
// shared workflow, mhidalgo-lab/bridge-release (P8-131, docs/dev/releasing.md).
//
//   node scripts/release.ts sync-version [--check] → writes (or checks) VERSION in packages/core/src/version.ts and
//                                                  the versions in the MCP Registry metadata (server.json, P7-14)
//                                                  and the Claude Code plugin manifest (P8-120) and the
//                                                  Agent Plugins manifest (P8-122), and the version the plugin
//                                                  launcher pins (P8-138)
//   node scripts/release.ts check-changesets     → part of `pnpm lint` (P8-84): every pending changeset names only
//                                                  packages changesets can version (not private, not ignored)
//
// Only the `relic-bridge` CLI package (apps/cli) is ever published.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PACKAGE_NAME = 'relic-bridge';
export const CLI_DIR = 'apps/cli';
export const VERSION_FILE = 'packages/core/src/version.ts';
/** MCP Registry metadata (P7-14): its own version and the npm package's must follow the CLI package. */
export const SERVER_JSON = 'server.json';
/** Claude Code plugin manifest (P8-120): the plugin's only version, following the npm package it launches. */
export const PLUGIN_JSON = 'plugins/relic-bridge/.claude-plugin/plugin.json';
/** Agent Plugins manifest (P8-122, https://agent-plugins.org): same rule as the Claude Code one. */
export const AGENT_PLUGIN_JSON = 'plugin.json';
/** Plugin manifests whose top-level `version` follows the CLI package. */
export const PLUGIN_MANIFESTS = [PLUGIN_JSON, AGENT_PLUGIN_JSON] as const;

/** The plugin launcher (P8-138): it pins the npm package it starts, in both plugin formats. */
export const LAUNCHER = 'plugins/relic-bridge/launch.mjs';

/** Strict SemVer (no build metadata), so the value is safe to put into workflow outputs and tag names. */
export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Changeset files waiting to be versioned (everything in `.changeset/` except its README and config). */
export function pendingChangesets(files: readonly string[]): string[] {
  return files.filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md');
}

/** A pending changeset that changesets cannot consume: it names a private or ignored package, or cannot be read. */
export interface ChangesetProblem {
  file: string;
  message: string;
}

const BUMP_LINE_RE = /^\s*(["']?)([^"':\s]+)\1\s*:\s*(major|minor|patch|none)\s*$/;

/**
 * The packages a changeset's front matter names, or `undefined` when it has no readable front matter. An empty front
 * matter (an "empty changeset") names none.
 */
export function changesetPackages(text: string): string[] | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return undefined;
  const end = lines.indexOf('---', 1);
  if (end === -1) return undefined;
  const names: string[] = [];
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '') continue;
    const m = BUMP_LINE_RE.exec(line);
    if (m === null) return undefined;
    names.push(m[2] as string);
  }
  return names;
}

/**
 * Splits pending changesets into those `changeset version` consumes and those it would leave behind forever (P8-84):
 * a changeset for a private package (`privatePackages.version: false`) or an ignored one is never versioned, so it
 * stays in `.changeset/` and keeps `plan` in `version` mode.
 */
export function classifyChangesets(
  changesets: readonly { file: string; text: string }[],
  versionable: ReadonlySet<string>,
): { consumable: string[]; problems: ChangesetProblem[] } {
  const consumable: string[] = [];
  const problems: ChangesetProblem[] = [];
  for (const { file, text } of changesets) {
    const names = changesetPackages(text);
    if (names === undefined) {
      problems.push({ file, message: 'has no readable front matter (`"relic-bridge": patch|minor|major`)' });
      continue;
    }
    const bad = names.filter((n) => !versionable.has(n));
    if (bad.length > 0) {
      problems.push({
        file,
        message:
          `names ${bad.map((n) => `"${n}"`).join(', ')}, which changesets never versions (private or ignored); ` +
          `use "${PACKAGE_NAME}" instead: it is the only published package`,
      });
      continue;
    }
    consumable.push(file);
  }
  return { consumable, problems };
}

/** Workspace packages changesets versions: not `private`, not in `.changeset/config.json` `ignore`. */
export function versionablePackages(root: string): Set<string> {
  const config = JSON.parse(readFileSync(`${root}/.changeset/config.json`, 'utf8')) as { ignore?: string[] };
  const ignored = new Set(config.ignore ?? []);
  const dirs = [
    ...['packages', 'apps'].flatMap((parent) =>
      readdirSync(`${root}/${parent}`).map((d) => `${root}/${parent}/${d}`),
    ),
    `${root}/site`,
  ];
  const out = new Set<string>();
  for (const dir of dirs) {
    const file = `${dir}/package.json`;
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; private?: boolean };
    if (typeof pkg.name === 'string' && pkg.private !== true && !ignored.has(pkg.name)) out.add(pkg.name);
  }
  return out;
}

function readChangesets(root: string): { file: string; text: string }[] {
  return pendingChangesets(readdirSync(`${root}/.changeset`)).map((file) => ({
    file,
    text: readFileSync(`${root}/.changeset/${file}`, 'utf8'),
  }));
}

const VERSION_CONST_RE = /export const VERSION = '([^']*)';/;

export function readVersionConst(source: string): string | undefined {
  return VERSION_CONST_RE.exec(source)?.[1];
}

export function writeVersionConst(source: string, version: string): string {
  if (!SEMVER_RE.test(version)) throw new Error(`Not a SemVer version: ${version}`);
  if (!VERSION_CONST_RE.test(source)) throw new Error(`No "export const VERSION = '…';" in ${VERSION_FILE}`);
  return source.replace(VERSION_CONST_RE, `export const VERSION = '${version}';`);
}

interface ServerJson {
  version?: unknown;
  packages?: { registryType?: unknown; identifier?: unknown; version?: unknown }[];
}

/** The versions in `server.json` that must equal the CLI version: the server's and its npm package's. */
export function serverJsonVersions(text: string): unknown[] {
  const doc = JSON.parse(text) as ServerJson;
  const npm = (doc.packages ?? []).filter((p) => p.registryType === 'npm' && p.identifier === PACKAGE_NAME);
  return [doc.version, ...npm.map((p) => p.version)];
}

/**
 * `server.json` with the server's and the npm package's versions set to `version`. Only those `"version": "…"` values
 * are rewritten in place, so the file keeps its formatting.
 */
export function writeServerJsonVersion(text: string, version: string): string {
  if (!SEMVER_RE.test(version)) throw new Error(`Not a SemVer version: ${version}`);
  let out = text;
  for (const old of new Set(serverJsonVersions(text))) {
    if (typeof old !== 'string' || old === version) continue;
    out = out.replaceAll(`"version": ${JSON.stringify(old)}`, `"version": ${JSON.stringify(version)}`);
  }
  const after = serverJsonVersions(out);
  if (after.length < 2 || after.some((v) => v !== version)) {
    throw new Error(`${SERVER_JSON}: could not set the server and npm package versions to ${version}`);
  }
  return out;
}

/** The plugin manifest's top-level `version` (undefined when it has none). */
export function pluginJsonVersion(text: string): unknown {
  return (JSON.parse(text) as { version?: unknown }).version;
}

/** `plugin.json` with its top-level `version` set to `version`, rewritten in place so the file keeps its formatting. */
export function writePluginJsonVersion(text: string, version: string, file: string = PLUGIN_JSON): string {
  if (!SEMVER_RE.test(version)) throw new Error(`Not a SemVer version: ${version}`);
  const old = pluginJsonVersion(text);
  if (typeof old !== 'string') throw new Error(`${file}: no "version" to set`);
  const out = text.replace(`"version": ${JSON.stringify(old)}`, `"version": ${JSON.stringify(version)}`);
  if (pluginJsonVersion(out) !== version) {
    throw new Error(`${file}: could not set the version to ${version}`);
  }
  return out;
}

const LAUNCHER_PIN_RE = /'npx -y relic-bridge@([^' ]+)'/;

export function launcherVersion(source: string): string | undefined {
  return LAUNCHER_PIN_RE.exec(source)?.[1];
}

export function writeLauncherVersion(source: string, version: string): string {
  if (!SEMVER_RE.test(version)) throw new Error(`Not a SemVer version: ${version}`);
  if (!LAUNCHER_PIN_RE.test(source)) throw new Error(`No pinned ${PACKAGE_NAME} in ${LAUNCHER}`);
  return source.replace(LAUNCHER_PIN_RE, `'npx -y ${PACKAGE_NAME}@${version}'`);
}

export function cliVersion(root: string): string {
  const pkg = JSON.parse(readFileSync(`${root}/${CLI_DIR}/package.json`, 'utf8')) as {
    name: string;
    version: string;
  };
  if (pkg.name !== PACKAGE_NAME) throw new Error(`${CLI_DIR}/package.json is not ${PACKAGE_NAME}`);
  if (!SEMVER_RE.test(pkg.version)) throw new Error(`Not a SemVer version: ${pkg.version}`);
  return pkg.version;
}

function main(argv: readonly string[]): number {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const [command, arg] = argv;
  switch (command) {
    case 'sync-version': {
      const version = cliVersion(root);
      const file = `${root}/${VERSION_FILE}`;
      const source = readFileSync(file, 'utf8');
      const serverFile = `${root}/${SERVER_JSON}`;
      const serverText = readFileSync(serverFile, 'utf8');
      const launcherFile = `${root}/${LAUNCHER}`;
      const launcher = readFileSync(launcherFile, 'utf8');
      const plugins = PLUGIN_MANIFESTS.map((name) => ({
        name,
        text: readFileSync(`${root}/${name}`, 'utf8'),
      }));
      if (arg === '--check') {
        const current = readVersionConst(source);
        if (current !== version) {
          console.error(
            `✗ ${VERSION_FILE} has VERSION '${current}', ${CLI_DIR}/package.json has '${version}'. Run node scripts/release.ts sync-version`,
          );
          return 1;
        }
        const listed = serverJsonVersions(serverText);
        if (listed.length < 2 || listed.some((v) => v !== version)) {
          console.error(
            `✗ ${SERVER_JSON} versions ${JSON.stringify(listed)} differ from ${CLI_DIR}/package.json '${version}'. Run node scripts/release.ts sync-version`,
          );
          return 1;
        }
        for (const { name, text } of plugins) {
          const plugin = pluginJsonVersion(text);
          if (plugin !== version) {
            console.error(
              `✗ ${name} has version ${JSON.stringify(plugin)}, ${CLI_DIR}/package.json has '${version}'. Run node scripts/release.ts sync-version`,
            );
            return 1;
          }
        }
        const pinned = launcherVersion(launcher);
        if (pinned !== version) {
          console.error(
            `✗ ${LAUNCHER} pins ${JSON.stringify(pinned)}, ${CLI_DIR}/package.json has '${version}'. Run node scripts/release.ts sync-version`,
          );
          return 1;
        }
        return 0;
      }
      writeFileSync(launcherFile, writeLauncherVersion(launcher, version));
      writeFileSync(file, writeVersionConst(source, version));
      writeFileSync(serverFile, writeServerJsonVersion(serverText, version));
      for (const { name, text } of plugins) {
        writeFileSync(`${root}/${name}`, writePluginJsonVersion(text, version, name));
      }
      return 0;
    }
    case 'check-changesets': {
      const { problems } = classifyChangesets(readChangesets(root), versionablePackages(root));
      for (const p of problems) console.error(`✗ .changeset/${p.file} ${p.message}`);
      return problems.length === 0 ? 0 : 1;
    }
    default:
      console.error('usage: release.ts sync-version [--check] | check-changesets');
      return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
