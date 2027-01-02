// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  AGENT_PLUGIN_JSON,
  changesetPackages,
  classifyChangesets,
  launcherVersion,
  PLUGIN_JSON,
  PLUGIN_MANIFESTS,
  pendingChangesets,
  pluginJsonVersion,
  readVersionConst,
  SEMVER_RE,
  versionablePackages,
  writeLauncherVersion,
  writePluginJsonVersion,
  writeVersionConst,
} from '../release.ts';

describe('pendingChangesets', () => {
  it('ignores the changeset README and config', () => {
    expect(pendingChangesets(['README.md', 'config.json', 'brave-cats.md'])).toEqual(['brave-cats.md']);
    expect(pendingChangesets(['README.md', 'config.json'])).toEqual([]);
  });
});

describe('changesets changesets cannot consume (P8-84)', () => {
  const versionable = new Set(['relic-bridge']);
  const ok = { file: 'ok.md', text: '---\n"relic-bridge": minor\n---\n\nNew tool.\n' };
  const privateOne = { file: 'core.md', text: "---\n'@relic-bridge/core': patch\n---\n\nFix.\n" };
  const ignored = { file: 'worker.md', text: '---\n"@relic-bridge/worker": patch\n---\n' };
  const broken = { file: 'broken.md', text: 'no front matter\n' };

  it('reads the package names of the front matter', () => {
    expect(changesetPackages(ok.text)).toEqual(['relic-bridge']);
    expect(changesetPackages('---\r\nrelic-bridge: patch\r\n"a": major\r\n---\r\n')).toEqual([
      'relic-bridge',
      'a',
    ]);
    expect(changesetPackages('---\n---\n\nEmpty changeset.\n')).toEqual([]);
    expect(changesetPackages(broken.text)).toBeUndefined();
    expect(changesetPackages('---\nrelic-bridge: huge\n---\n')).toBeUndefined();
    expect(changesetPackages('---\nrelic-bridge: patch\n')).toBeUndefined();
  });

  it('refuses a private or ignored package and names the published one', () => {
    const { consumable, problems } = classifyChangesets([ok, privateOne, ignored, broken], versionable);
    expect(consumable).toEqual(['ok.md']);
    expect(problems.map((p) => p.file)).toEqual(['core.md', 'worker.md', 'broken.md']);
    expect(problems[0]?.message).toMatch(/"@relic-bridge\/core".*use "relic-bridge" instead/);
    expect(problems[2]?.message).toMatch(/front matter/);
  });

  it('only relic-bridge is versionable in this workspace (private packages and the ignored worker are not)', () => {
    const root = new URL('../..', import.meta.url).pathname;
    expect([...versionablePackages(root)]).toEqual(['relic-bridge']);
  });

  it('versionablePackages honours private, ignore and a missing package.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'rb-changesets-'));
    const pkg = (dir: string, body: object): void => {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, 'package.json'), JSON.stringify(body));
    };
    mkdirSync(join(root, '.changeset'));
    writeFileSync(join(root, '.changeset/config.json'), JSON.stringify({ ignore: ['ignored-app'] }));
    pkg('apps/cli', { name: 'pub' });
    pkg('apps/worker', { name: 'ignored-app' });
    pkg('packages/core', { name: '@x/core', private: true });
    mkdirSync(join(root, 'packages/empty'));
    pkg('site', { name: 'site', private: true });
    expect([...versionablePackages(root)]).toEqual(['pub']);
  });

  it('the check-changesets command passes on this repository', () => {
    const run = spawnSync(process.execPath, ['scripts/release.ts', 'check-changesets'], {
      cwd: new URL('../..', import.meta.url).pathname,
      encoding: 'utf8',
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});

describe('version constant', () => {
  const source = "// x\nexport const VERSION = '0.0.0';\nexport const OTHER = 1;\n";

  it('reads and rewrites only the VERSION constant', () => {
    expect(readVersionConst(source)).toBe('0.0.0');
    const next = writeVersionConst(source, '0.1.0');
    expect(readVersionConst(next)).toBe('0.1.0');
    expect(next).toContain('export const OTHER = 1;');
  });

  it('refuses non-SemVer input (it ends up in tags and workflow outputs)', () => {
    expect(() => writeVersionConst(source, "0.1.0'; evil()")).toThrow(/SemVer/);
    expect(() => writeVersionConst('no constant here', '0.1.0')).toThrow(/VERSION/);
    expect(SEMVER_RE.test('1.2.3-rc.1')).toBe(true);
    expect(SEMVER_RE.test('1.2.3\nmode=publish')).toBe(false);
  });
});

describe('launcher version (P8-138)', () => {
  const source = "const server = spawn('npx -y relic-bridge@0.13.0', {";

  it('reads and rewrites the pinned package', () => {
    expect(launcherVersion(source)).toBe('0.13.0');
    expect(writeLauncherVersion(source, '0.14.0')).toBe(
      "const server = spawn('npx -y relic-bridge@0.14.0', {",
    );
    expect(() => writeLauncherVersion("spawn('npx -y relic-bridge')", '0.14.0')).toThrow(/No pinned/);
    expect(() => writeLauncherVersion(source, '1.0.0 && x')).toThrow(/Not a SemVer/);
  });
});

describe('plugin manifest version (P8-120)', () => {
  const source = '{\n  "name": "relic-bridge",\n  "version": "0.7.0",\n  "keywords": ["mcp"]\n}\n';

  it('rewrites only the top-level version, keeping the formatting', () => {
    const next = writePluginJsonVersion(source, '0.13.1');
    expect(pluginJsonVersion(next)).toBe('0.13.1');
    expect(next).toBe(source.replace('0.7.0', '0.13.1'));
    expect(writePluginJsonVersion(source, '0.7.0')).toBe(source);
  });

  it('refuses non-SemVer input and a manifest without a version', () => {
    expect(() => writePluginJsonVersion(source, 'latest')).toThrow(/SemVer/);
    expect(() => writePluginJsonVersion('{ "name": "relic-bridge" }', '0.1.0')).toThrow(/no "version"/);
  });

  it('names the manifest it could not update, and covers the Agent Plugins manifest (P8-122)', () => {
    expect(() => writePluginJsonVersion('{ "name": "relic-bridge" }', '0.1.0', AGENT_PLUGIN_JSON)).toThrow(
      /^plugin\.json: no "version"/,
    );
    expect(PLUGIN_MANIFESTS).toEqual([PLUGIN_JSON, AGENT_PLUGIN_JSON]);
  });
});

describe('the release workflows (THREAT_MODEL T18, P8-131)', () => {
  interface Job {
    uses?: string;
    permissions?: Record<string, string>;
    with?: Record<string, unknown>;
  }
  const load = (file: string) =>
    parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8')) as {
      on: Record<string, { branches?: string[] }>;
      permissions: Record<string, string>;
      jobs: Record<string, Job>;
    };
  const SHARED = /^mhidalgo-lab\/bridge-release\/\.github\/workflows\/(release|build)\.yml@([0-9a-f]{40})$/;

  it('release.yml only calls the shared workflow, from main and release/*, behind the opt-in variable', () => {
    const { on, permissions, jobs } = load('release.yml');
    expect(Object.keys(on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(on['push']?.branches).toEqual(['main', 'release/*']);
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(['release']);
    expect(SHARED.exec(jobs['release']?.uses ?? '')?.[1]).toBe('release');
    expect(jobs['release']?.with).toEqual({
      package: 'relic-bridge',
      enabled: "${{ vars.RB_RELEASE_ENABLED == 'true' }}",
      dockerfile: 'Dockerfile',
    });
  });

  it('docker.yml builds what a release builds, at the same commit of the shared workflow, read-only', () => {
    const { on, permissions, jobs } = load('docker.yml');
    expect(Object.keys(on).sort()).toEqual(['pull_request', 'schedule']);
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(['build']);
    const release = load('release.yml').jobs['release'];
    expect(SHARED.exec(jobs['build']?.uses ?? '')?.[1]).toBe('build');
    expect(SHARED.exec(jobs['build']?.uses ?? '')?.[2]).toBe(SHARED.exec(release?.uses ?? '')?.[2]);
    expect(jobs['build']?.permissions).toEqual({ contents: 'read' });
    expect(jobs['build']?.with?.['fail-on-vulnerabilities']).toBeUndefined(); // the default: fail
  });

  it('the scripts the shared workflow calls exist, and the release check misses nothing (P8-84)', () => {
    const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['version-packages']).toMatch(/changeset version .*gen-db-fixtures\.ts --next-release/);
    expect(scripts['lint']).toContain('release.ts check-changesets');
    expect(scripts['smoke:docker']).toBe('scripts/docker-smoke.sh');
    // In this order: the package that is checked, and then packed, is the build without test hooks.
    expect(scripts['release:check']?.split(' && ')).toEqual([
      'pnpm lint',
      'node scripts/gen-db-fixtures.ts --check-release',
      'pnpm typecheck',
      'pnpm test',
      'RB_TEST_HOOKS=0 pnpm build',
      'pnpm check:package',
    ]);
  });
});
