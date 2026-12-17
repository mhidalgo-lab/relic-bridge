// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  AGENT_PLUGIN_JSON,
  changesetPackages,
  changesetReport,
  classifyChangesets,
  DEPENDENCY_CHANGESET,
  type DependencyChange,
  decideMode,
  decidePlan,
  dependencyChanges,
  dependencyChangesetText,
  extractNotes,
  type Manifest,
  PLUGIN_JSON,
  PLUGIN_MANIFESTS,
  pendingChangesets,
  pluginJsonVersion,
  type ReleaseState,
  readAtRef,
  readVersionConst,
  releaseRef,
  resolveTagCommit,
  runtimeImage,
  SEMVER_RE,
  shippedDependencies,
  shippedDirs,
  versionablePackages,
  withDependencyChanges,
  writePluginJsonVersion,
  writeVersionConst,
} from '../release.ts';
import { evalGuard } from './gha-expr.ts';

describe('pendingChangesets / decideMode', () => {
  it('ignores the changeset README and config', () => {
    expect(pendingChangesets(['README.md', 'config.json', 'brave-cats.md'])).toEqual(['brave-cats.md']);
    expect(pendingChangesets(['README.md', 'config.json'])).toEqual([]);
  });

  it('versions first, then publishes only unpublished versions', () => {
    expect(decideMode(2, false)).toBe('version');
    expect(decideMode(1, true)).toBe('version');
    expect(decideMode(0, false)).toBe('publish');
    expect(decideMode(0, true)).toBe('none');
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

  it('plan warns about each one, and fails when no pending changeset can be consumed', () => {
    expect(changesetReport([], versionable)).toEqual({ warnings: [] });
    expect(changesetReport([ok], versionable)).toEqual({ warnings: [] });
    const mixed = changesetReport([ok, privateOne], versionable);
    expect(mixed.error).toBeUndefined();
    expect(mixed.warnings).toEqual([
      expect.stringMatching(/^\.changeset\/core\.md names "@relic-bridge\/core"/),
    ]);
    const stuck = changesetReport([privateOne, ignored], versionable);
    expect(stuck.warnings).toHaveLength(2);
    expect(stuck.error).toMatch(/2 pending changeset\(s\) and none can be consumed/);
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

describe('extractNotes', () => {
  const changelog = '# relic-bridge\n\n## 0.2.0\n\n- second\n\n## 0.1.0\n\n### Minor Changes\n\n- first\n';

  it('returns the body of one version section', () => {
    expect(extractNotes(changelog, '0.2.0')).toBe('- second');
    expect(extractNotes(changelog, '0.1.0')).toBe('### Minor Changes\n\n- first');
  });

  it('is undefined for a missing or empty section', () => {
    expect(extractNotes(changelog, '9.9.9')).toBeUndefined();
    expect(extractNotes('## 1.0.0\n\n## 0.9.0\n- x\n', '1.0.0')).toBeUndefined();
  });

  it('does not match a version prefix', () => {
    expect(extractNotes('## 0.1.0-beta.1\n- beta\n', '0.1.0')).toBeUndefined();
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

describe('decidePlan (idempotent reruns, tag safety)', () => {
  const head = 'a'.repeat(40);
  const other = 'b'.repeat(40);
  const base: ReleaseState = {
    pending: 0,
    published: false,
    released: false,
    tagCommit: undefined,
    headSha: head,
  };

  it('versions first, whatever else is true', () => {
    expect(decidePlan({ ...base, pending: 1, tagCommit: other, released: true })).toBe('version');
  });

  it('publishes an unpublished version', () => {
    expect(decidePlan(base)).toBe('publish');
    expect(decidePlan({ ...base, tagCommit: head })).toBe('publish');
  });

  it('creates only the GitHub Release when npm has the version but GitHub does not', () => {
    expect(decidePlan({ ...base, published: true })).toBe('release');
    expect(decidePlan({ ...base, published: true, tagCommit: head })).toBe('release');
  });

  it('does nothing once both exist, even though the tag is on an older commit', () => {
    expect(decidePlan({ ...base, published: true, released: true, tagCommit: other })).toBe('none');
  });

  it('refuses a tag on another commit', () => {
    expect(() => decidePlan({ ...base, tagCommit: other })).toThrow(/another commit/);
    expect(() => decidePlan({ ...base, published: true, tagCommit: other })).toThrow(/another commit/);
  });

  it('refuses a GitHub Release without the npm version', () => {
    expect(() => decidePlan({ ...base, released: true })).toThrow(/not on npm/);
  });
});

describe('resolveTagCommit', () => {
  const commit = 'c'.repeat(40);
  const tagObj = 'd'.repeat(40);

  it('is undefined for a missing tag', () => {
    expect(resolveTagCommit('o/r', 'v1.0.0', () => undefined)).toBeUndefined();
  });

  it('returns the commit of a lightweight tag', () => {
    const calls: string[] = [];
    const fetchJson = (path: string) => {
      calls.push(path);
      return { object: { sha: commit, type: 'commit' } };
    };
    expect(resolveTagCommit('o/r', 'v1.0.0', fetchJson)).toBe(commit);
    expect(calls).toEqual(['repos/o/r/git/ref/tags/v1.0.0']);
  });

  it('follows annotated tags', () => {
    const fetchJson = (path: string) =>
      path.endsWith('/git/ref/tags/v1.0.0')
        ? { object: { sha: tagObj, type: 'tag' } }
        : path.endsWith(`/git/tags/${tagObj}`)
          ? { object: { sha: commit, type: 'commit' } }
          : undefined;
    expect(resolveTagCommit('o/r', 'v1.0.0', fetchJson)).toBe(commit);
  });

  it('rejects malformed or non-commit targets', () => {
    expect(() =>
      resolveTagCommit('o/r', 'v1', () => ({ object: { sha: 'nope', type: 'commit' } })),
    ).toThrow();
    expect(() => resolveTagCommit('o/r', 'v1', () => ({ object: { sha: commit, type: 'tree' } }))).toThrow(
      /tree/,
    );
    expect(() => resolveTagCommit('o/r', 'v1', () => ({ object: { sha: tagObj, type: 'tag' } }))).toThrow(
      /deep/,
    );
  });
});

describe('shipped dependency updates without a changeset (P8-130)', () => {
  const ws = (entries: Record<string, Manifest>) => new Map(Object.entries(entries));
  const manifests = ws({
    'apps/cli': {
      name: 'relic-bridge',
      dependencies: { hono: '4.0.0', zod: '4.0.0' },
      devDependencies: { '@relic-bridge/core': 'workspace:*', tsdown: '0.1.0' },
    },
    'packages/core': {
      name: '@relic-bridge/core',
      dependencies: { '@relic-bridge/auth': 'workspace:*', zod: '4.0.0' },
      devDependencies: { vitest: '5.0.0' },
    },
    'packages/auth': { name: '@relic-bridge/auth', dependencies: { jose: '6.0.0' } },
    'packages/unused': { name: '@relic-bridge/unused', dependencies: { lodash: '4.0.0' } },
    'apps/worker': { name: '@relic-bridge/worker', dependencies: { '@relic-bridge/core': 'workspace:*' } },
  });

  it('ships the CLI and the workspace packages it bundles, transitively, and their dependencies only', () => {
    const dirs = shippedDirs(manifests);
    expect(dirs).toEqual(['apps/cli', 'packages/core', 'packages/auth']);
    expect(Object.fromEntries(shippedDependencies(manifests, dirs))).toEqual({
      hono: { spec: '4.0.0', bundled: false },
      jose: { spec: '6.0.0', bundled: true },
      zod: { spec: '4.0.0', bundled: false },
    });
  });

  it('on this repository: no dev tooling, site, spikes or worker', () => {
    const root = new URL('../../', import.meta.url);
    const real = new Map<string, Manifest>();
    for (const dir of [
      'apps/cli',
      'apps/worker',
      'packages/core',
      'packages/auth',
      'packages/http-app',
      'packages/storage',
      'packages/storage-sqlite',
      'packages/admin-ui',
    ]) {
      real.set(dir, JSON.parse(readFileSync(new URL(`${dir}/package.json`, root), 'utf8')) as Manifest);
    }
    const dirs = shippedDirs(real);
    expect(dirs).not.toContain('apps/worker');
    expect(dirs).toEqual(
      expect.arrayContaining(['apps/cli', 'packages/core', 'packages/http-app', 'packages/auth']),
    );
    const deps = shippedDependencies(real, dirs);
    for (const tool of ['tsdown', 'vitest', 'fast-check', '@modelcontextprotocol/client', 'wrangler']) {
      expect(deps.has(tool), tool).toBe(false);
    }
    expect(deps.get('jose')?.bundled).toBe(true);
    expect(deps.get('@modelcontextprotocol/server')?.bundled).toBe(false);
  });

  it('refuses a workspace dependency outside the workspace and odd names or specifiers', () => {
    expect(() =>
      shippedDirs(ws({ 'apps/cli': { name: 'relic-bridge', dependencies: { '@x/y': 'workspace:*' } } })),
    ).toThrow(/not in the workspace/);
    const bad = (dependencies: Record<string, string>) => {
      const m = ws({ 'apps/cli': { name: 'relic-bridge', dependencies } });
      return () => shippedDependencies(m, ['apps/cli']);
    };
    expect(bad({ 'Evil`name': '1.0.0' })).toThrow(/dependency name/);
    expect(bad({ ok: '1.0.0 [x](https://e.test)' })).toThrow(/specifier/);
    expect(bad({ ok: 'github:a/b#c' })).toThrow(/specifier/);
  });

  it('finds changed, added and removed dependencies and a new runtime image; nothing when unchanged', () => {
    const before = new Map([
      ['a', { spec: '1.0.0', bundled: true }],
      ['b', { spec: '2.0.0', bundled: false }],
      ['gone', { spec: '3.0.0', bundled: true }],
    ]);
    const after = new Map([
      ['a', { spec: '1.1.0', bundled: true }],
      ['b', { spec: '2.0.0', bundled: false }],
      ['new', { spec: '0.1.0', bundled: false }],
    ]);
    expect(
      dependencyChanges(before, before, `img@sha256:${'a'.repeat(64)}`, `img@sha256:${'a'.repeat(64)}`),
    ).toEqual([]);
    const changes = dependencyChanges(
      before,
      after,
      `img@sha256:${'a'.repeat(64)}`,
      `img@sha256:${'b'.repeat(64)}`,
    );
    expect(changes.map((c) => [c.name, c.from, c.to])).toEqual([
      ['a', '1.0.0', '1.1.0'],
      ['gone', '3.0.0', undefined],
      ['new', undefined, '0.1.0'],
      ['Docker runtime base image', `img@sha256:${'a'.repeat(64)}`, `img@sha256:${'b'.repeat(64)}`],
    ]);
  });

  it('reads the runtime image pin of the Dockerfile and refuses an odd one', () => {
    const digest = 'c'.repeat(64);
    expect(
      runtimeImage(
        `ARG NODE_BUILD_IMAGE=node:26\nARG NODE_RUNTIME_IMAGE=gcr.io/d/n:nonroot@sha256:${digest}\n`,
      ),
    ).toBe(`gcr.io/d/n:nonroot@sha256:${digest}`);
    expect(runtimeImage(undefined)).toBeUndefined();
    expect(runtimeImage('FROM scratch\n')).toBeUndefined();
    expect(() => runtimeImage('ARG NODE_RUNTIME_IMAGE=Evil`$(x)\n')).toThrow(/NODE_RUNTIME_IMAGE/);
    const repoDockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    expect(runtimeImage(repoDockerfile)).toMatch(/^gcr\.io\/distroless\/.+@sha256:[0-9a-f]{64}$/);
  });

  it('writes a relic-bridge patch changeset that check-changesets accepts, or nothing', () => {
    const changes: DependencyChange[] = [
      { name: 'jose', from: '6.2.19', to: '6.3.1', bundled: true },
      { name: 'hono', from: '4.13.23', to: '4.13.26', bundled: false },
      { name: 'new', from: undefined, to: '1.0.0', bundled: false },
      { name: 'old', from: '1.0.0', to: undefined, bundled: true },
      {
        name: 'Docker runtime base image',
        from: `g/n:nonroot@sha256:${'1'.repeat(64)}`,
        to: `g/n:nonroot@sha256:${'2'.repeat(64)}`,
        bundled: false,
        image: true,
      },
    ];
    expect(dependencyChangesetText('0.13.2', [])).toBeUndefined();
    const text = dependencyChangesetText('0.13.2', changes) as string;
    expect(text).toBe(
      [
        '---',
        '"relic-bridge": patch',
        '---',
        '',
        'Dependency updates since 0.13.2:',
        '',
        '- `jose` 6.2.19 → 6.3.1 (bundled)',
        '- `hono` 4.13.23 → 4.13.26',
        '- `new` 1.0.0: new',
        '- `old` (bundled): removed (was 1.0.0)',
        '- Docker image: built on `g/n:nonroot` (`sha256:222222222222`), was `g/n:nonroot` (`sha256:111111111111`)',
        '',
      ].join('\n'),
    );
    const { consumable, problems } = classifyChangesets(
      [{ file: 'dependency-updates.md', text }],
      new Set(['relic-bridge']),
    );
    expect(problems).toEqual([]);
    expect(consumable).toHaveLength(1);
    expect(DEPENDENCY_CHANGESET).toBe('.changeset/dependency-updates.md');
    expect(() => dependencyChangesetText('1.0', changes)).toThrow(/SemVer/);
  });

  it('reads a file at the release tag through the contents API, undefined when missing', () => {
    const seen: string[] = [];
    const fetchJson = (path: string) => {
      seen.push(path);
      return path.includes('missing')
        ? undefined
        : { type: 'file', encoding: 'base64', content: Buffer.from('{"name":"x"}').toString('base64') };
    };
    expect(readAtRef('o/r', 'apps/cli/package.json', 'v1.2.3', fetchJson)).toBe('{"name":"x"}');
    expect(readAtRef('o/r', 'missing/package.json', 'v1.2.3', fetchJson)).toBeUndefined();
    expect(seen[0]).toBe('repos/o/r/contents/apps/cli/package.json?ref=v1.2.3');
    expect(() => readAtRef('o/r', 'a', 'v1', () => ({ type: 'dir' }))).toThrow(/unexpected contents/);
  });

  it('opens the version PR only when the plan would do nothing and a shipped dependency changed', () => {
    expect(withDependencyChanges('none', 2)).toBe('version');
    expect(withDependencyChanges('none', 0)).toBe('none');
    for (const mode of ['version', 'publish', 'release'] as const)
      expect(withDependencyChanges(mode, 3)).toBe(mode);
  });
});

interface Step {
  id?: string;
  env?: Record<string, string>;
  uses?: string;
  run?: string;
  if?: string;
}
interface Job {
  permissions?: Record<string, string>;
  steps?: Step[];
  needs?: string | string[];
  environment?: { name?: string } | string;
  if?: string;
  outputs?: Record<string, string>;
}

describe('.github/workflows/release.yml (THREAT_MODEL T18, P1-16)', () => {
  const workflow = parse(
    readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'),
  ) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: { [name: string]: Job; build?: Job; publish?: Job };
  };
  const jobs = Object.entries(workflow.jobs);
  const oidcJobs = jobs.filter(([, job]) => job.permissions?.['id-token'] === 'write');
  // Anything that installs dependencies or runs repository code.
  const RUNS_PROJECT_CODE =
    /\b(pnpm|yarn|npx|corepack|bun|deno)\b|\bnode\s|\bnpm\s+(install|i|ci|run|run-script|exec|test|rebuild|pack|start|x)\b|\.\/|\bscripts\//;

  it('never runs on pull requests and grants nothing by default', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(workflow.permissions).toEqual({});
  });

  it('only the publish and registry jobs can mint an OIDC token', () => {
    expect(oidcJobs.map(([name]) => name)).toEqual(['publish', 'registry']);
  });

  it('the OIDC job checks nothing out and runs no project or dependency code', () => {
    for (const [, job] of oidcJobs) {
      for (const step of job.steps ?? []) {
        expect(step.uses ?? '').not.toMatch(/^actions\/checkout@|^pnpm\/action-setup@/);
        expect(step.run ?? '').not.toMatch(RUNS_PROJECT_CODE);
        if (/npm\s+stage\s+publish/.test(step.run ?? '')) expect(step.run).toContain('--ignore-scripts');
      }
    }
  });

  it('jobs that install dependencies have no id-token and a read-only token', () => {
    const installing = jobs.filter(([, job]) =>
      (job.steps ?? []).some((s) => /pnpm install/.test(s.run ?? '')),
    );
    expect(installing.length).toBeGreaterThan(0);
    for (const [, job] of installing) expect(job.permissions?.['id-token']).toBeUndefined();
    expect(workflow.jobs.build?.permissions).toEqual({ contents: 'read' });
  });

  it('the version job writes the dependency changeset before versioning, with the job token through env (P8-130)', () => {
    const steps = workflow.jobs['version']?.steps ?? [];
    const dep = steps.findIndex(
      (s) => (s.run ?? '').trim() === 'node scripts/release.ts dependency-changeset',
    );
    const action = steps.findIndex((s) => (s.uses ?? '').startsWith('changesets/action/version@'));
    expect(dep).toBeGreaterThan(steps.findIndex((s) => /pnpm install/.test(s.run ?? '')));
    expect(dep).toBeLessThan(action);
    expect(steps[dep]?.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    expect(workflow.jobs['version']?.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
    expect(workflow.jobs['plan']?.permissions).toEqual({ contents: 'read' });
  });

  it('a release cannot leave main without the DB fixture of its minor (P8-84)', () => {
    const runs = (workflow.jobs.build?.steps ?? []).map((s) => s.run ?? '');
    const check = runs.findIndex((r) => r.includes('gen-db-fixtures.ts --check-release "$VERSION"'));
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(runs.findIndex((r) => r.includes('check-package.ts')));
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['version-packages']).toMatch(/changeset version .*gen-db-fixtures\.ts --next-release/);
    expect(pkg.scripts['lint']).toContain('release.ts check-changesets');
  });

  it('publish waits for build, the release environment, main and the opt-in variable', () => {
    const publish = workflow.jobs.publish;
    expect(publish?.needs).toEqual(['plan', 'build']);
    expect(publish?.environment).toMatchObject({ name: 'release' });
    for (const job of [publish, workflow.jobs.build]) {
      expect(job?.if).toContain("vars.RB_RELEASE_ENABLED == 'true'");
    }
  });

  describe('runs from main or release/x.y only (P8-68)', () => {
    const ctx = (ref: string, enabled = 'true') => ({
      'github.ref': ref,
      'vars.RB_RELEASE_ENABLED': enabled,
      'needs.plan.outputs.mode': 'publish',
    });
    const guarded = (['plan', 'build', 'publish'] as const).map((name) => {
      const guard = workflow.jobs[name]?.if;
      expect(guard, name).toBeTypeOf('string');
      return [name, guard as string] as const;
    });

    it('triggers on pushes to main and release/*', () => {
      expect((workflow.on['push'] as { branches: string[] }).branches).toEqual(['main', 'release/*']);
    });

    it.each(['refs/heads/main', 'refs/heads/release/1.2'])('%s passes every release job guard', (ref) => {
      for (const [name, guard] of guarded) expect(evalGuard(guard, ctx(ref)), name).toBe(true);
    });

    it.each([
      'refs/heads/feature/x',
      'refs/heads/mainline',
      'refs/heads/releases/1.2',
      'refs/heads/backport/release/1.2',
      'refs/tags/v1.2.3',
      'refs/tags/release/1.2',
      'refs/pull/7/merge',
    ])('%s is skipped by every release job', (ref) => {
      for (const [name, guard] of guarded) expect(evalGuard(guard, ctx(ref)), name).toBe(false);
    });

    it('build and publish still need the opt-in variable on a release branch', () => {
      for (const name of ['build', 'publish'] as const) {
        expect(evalGuard(workflow.jobs[name]?.if as string, ctx('refs/heads/release/1.2', 'false'))).toBe(
          false,
        );
      }
    });

    it('plan refuses refs the job guard lets through but the ruleset does not cover, and other minors', () => {
      expect(releaseRef('refs/heads/main', '1.3.0')).toEqual({ backport: false, npmTag: 'latest' });
      expect(releaseRef('refs/heads/release/1.2', '1.2.4')).toEqual({
        backport: true,
        npmTag: 'release-1.2',
      });
      expect(() => releaseRef('refs/heads/release/1.2/x', '1.2.4')).toThrow(/main or release/);
      expect(() => releaseRef('refs/heads/release/next', '1.2.4')).toThrow(/main or release/);
      expect(() => releaseRef('refs/tags/v1.2.4', '1.2.4')).toThrow(/main or release/);
      expect(() => releaseRef('refs/heads/release/1.2', '1.3.0')).toThrow(/only release 1\.2\.x/);
      expect(() => releaseRef('refs/heads/release/1.2', '11.2.0')).toThrow(/only release 1\.2\.x/);
      expect(() => releaseRef('', '1.2.4')).toThrow(/main or release/);
    });

    it('a backport is staged with its own dist-tag, never latest, and is not the latest GitHub Release', () => {
      const runs = (workflow.jobs.publish?.steps ?? []).map((s) => s.run ?? '').join('\n');
      expect(workflow.jobs['plan']?.outputs).toMatchObject({
        'npm-tag': '${{ steps.plan.outputs.npm-tag }}',
      });
      expect(runs).toMatch(/npm stage publish [^\n]*\\\n\s*--tag "\$NPM_TAG"/);
      expect(runs).toContain('main publishes with the latest tag only');
      expect(runs).toContain('publishes ${line}.x as release-${line} only');
      expect(runs).toMatch(/latest=true; \[\[ "\$NPM_TAG" == latest \]\] \|\| latest=false/);
      expect(runs).toContain('--latest="$latest"');
    });
  });

  it('publish verifies the checksums before attesting or publishing', () => {
    const steps = (workflow.jobs.publish?.steps ?? []).map((s) => `${s.uses ?? ''} ${s.run ?? ''}`);
    const verify = steps.findIndex((s) => s.includes('sha256sum -c --strict SHA256SUMS'));
    const attest = steps.findIndex((s) => s.includes('actions/attest@'));
    const publish = steps.findIndex((s) => /npm stage publish/.test(s));
    expect(verify).toBeGreaterThan(-1);
    expect(verify).toBeLessThan(attest);
    expect(attest).toBeLessThan(publish);
  });

  it('attests the release assets and uploads the bundle as <asset>.intoto.jsonl (Scorecard Signed-Releases, P8-54)', () => {
    const publish = workflow.jobs.publish;
    const steps = publish?.steps ?? [];
    const provenance = steps.find((s) => s.id === 'provenance');
    expect(provenance?.uses).toMatch(/^actions\/attest(-build-provenance)?@[0-9a-f]{40}$/);
    expect(publish?.permissions).toMatchObject({ 'id-token': 'write', attestations: 'write' });
    const release = steps.find((s) => /gh release create/.test(s.run ?? ''));
    expect(release?.env?.['BUNDLE_PATH']).toBe('${{ steps.provenance.outputs.bundle-path }}');
    expect(release?.run).toContain('relic-bridge-${VERSION}.intoto.jsonl');
    // the bundle is created after the checksums are verified and is not part of SHA256SUMS
    expect(release?.run).not.toContain('dist-release/release/relic-bridge-${VERSION}.intoto.jsonl');
    // nothing else got more permissions for it
    for (const [name, job] of jobs) {
      if (name !== 'publish') expect(job.permissions?.['attestations']).toBeUndefined();
    }
  });

  it('stages on npm and never publishes directly (second approval with 2FA on npmjs.com)', () => {
    const steps = workflow.jobs.publish?.steps ?? [];
    for (const step of steps)
      expect(step.run ?? '').not.toMatch(/\bnpm\s+publish\b|\bnpm\s+stage\s+approve\b/);
    const stage = steps.find((s) => /npm\s+stage\s+publish/.test(s.run ?? ''));
    expect(stage?.if).toBe("steps.npm.outputs.published == 'false'");
    for (const flag of ['--provenance', '--access public', '--ignore-scripts']) {
      expect(stage?.run).toContain(flag);
    }
    // an absolute path (npm reads a relative a/b.tgz as a git shorthand)
    expect(stage?.run).toContain('"${PWD}/dist-release/release/');
  });

  it('creates the GitHub Release only once the version is live on npm', () => {
    const steps = workflow.jobs.publish?.steps ?? [];
    const release = steps.find((s) => /gh release create/.test(s.run ?? ''));
    expect(release?.if).toBe("steps.npm.outputs.published == 'true'");
  });

  describe('stage step reruns (stub npm)', () => {
    const stage = (workflow.jobs.publish?.steps ?? []).find((s) => /npm\s+stage\s+publish/.test(s.run ?? ''));

    function run(npmScript: string) {
      const dir = mkdtempSync(join(tmpdir(), 'stage-'));
      mkdirSync(join(dir, 'dist-release/release'), { recursive: true });
      writeFileSync(join(dir, 'dist-release/release/relic-bridge-1.2.3.tgz'), 'x');
      const mk = (name: string, body: string) => {
        writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
        chmodSync(join(dir, name), 0o755);
      };
      mk('npm', npmScript);
      const result = spawnSync('bash', ['-c', `set -eo pipefail\n${stage?.run}`], {
        env: {
          PATH: `${dir}:${process.env['PATH']}`,
          VERSION: '1.2.3',
          RUNNER_TEMP: dir,
          GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        },
        encoding: 'utf8',
        cwd: dir,
      });
      let summary = '';
      try {
        summary = readFileSync(join(dir, 'summary.md'), 'utf8');
      } catch {
        // no summary written
      }
      return { ...result, summary };
    }
    // `--version` answers a current npm; any other call is the stage command.
    const stub = (stageBody: string, version = '11.16.0') =>
      `if [[ "$1" == --version ]]; then echo ${version}; exit 0; fi\necho "$@" >> "$RUNNER_TEMP/calls"\n${stageBody}`;

    it('stages once and reports that approval is pending', () => {
      const r = run(stub('echo staged; exit 0'));
      expect(r.status).toBe(0);
      expect(r.summary).toMatch(/staged, not published/);
      expect(r.summary).toMatch(/sha512-/);
    });

    it('treats "already staged, not approved" as awaiting approval, not a failure', () => {
      const r = run(
        stub('echo "npm error code E409" >&2; echo "npm error cannot publish over staged 1.2.3" >&2; exit 1'),
      );
      expect(r.status).toBe(0);
      expect(r.summary).toMatch(/already staged/);
      expect(r.stdout).toMatch(/nothing staged again/);
    });

    it('fails on any other error', () => {
      const r = run(stub('echo "npm error code E403" >&2; echo "npm error forbidden" >&2; exit 1'));
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/npm stage publish failed/);
    });

    it('refuses an npm too old for staged publishing', () => {
      const r = run(stub('exit 0', '11.14.9'));
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/too old/);
    });
  });

  // P8-125: the MCP Registry listing.
  describe('registry job (P8-125)', () => {
    const registry = workflow.jobs['registry'];
    const steps = registry?.steps ?? [];
    const guard = registry?.if as string;
    // `live` is the publish job's `live-on-npm` output; '' when publish was skipped.
    const ctx = (ref: string, live: string, enabled = 'true') => ({
      'github.ref': ref,
      'vars.RB_RELEASE_ENABLED': enabled,
      'needs.publish.outputs.live-on-npm': live,
    });
    // By name, so a test never silently gets no step when the line it checks is edited away.
    const named = (name: string): Step => {
      const found = steps.find((s) => (s as Step & { name?: string }).name === name);
      if (found?.run === undefined) throw new Error(`registry step "${name}" not found`);
      return found;
    };

    it('runs only on main, only once publish found the version live on npm, only with the opt-in variable', () => {
      expect(evalGuard(guard, ctx('refs/heads/main', 'true'))).toBe(true);
      // only staged on npm (the registry would refuse it), or publish skipped
      for (const live of ['false', '']) {
        expect(evalGuard(guard, ctx('refs/heads/main', live)), live).toBe(false);
      }
      expect(evalGuard(guard, ctx('refs/heads/main', 'true', 'false'))).toBe(false);
      for (const ref of [
        'refs/heads/release/1.2',
        'refs/pull/7/merge',
        'refs/tags/v1.2.3',
        'refs/heads/mainline',
      ]) {
        expect(evalGuard(guard, ctx(ref, 'true')), ref).toBe(false);
      }
    });

    // A "Re-run failed jobs" after the npm approval reuses plan mode `publish`, yet `publish` finds the version on npm
    // and creates the GitHub Release; keying on the plan mode would leave that version unlisted for good.
    it('keys on what publish found on npm, not on the plan mode', () => {
      expect(guard).not.toContain('needs.plan.outputs.mode');
      expect(workflow.jobs.publish?.outputs).toEqual({ 'live-on-npm': '${{ steps.npm.outputs.published }}' });
      const publishSteps = workflow.jobs.publish?.steps ?? [];
      expect(publishSteps.find((s) => /gh release create/.test(s.run ?? ''))?.if).toBe(
        "steps.npm.outputs.published == 'true'",
      );
    });

    it('retries the registry and download calls and bounds them in time', () => {
      for (const name of ['Already listed?', 'Download and verify mcp-publisher']) {
        expect(named(name).run, name).toMatch(/--max-time \d+ --retry \d+/);
      }
      expect(named('Check the listing').run).toMatch(/curl [^\n]*--max-time \d+/);
    });

    it('waits for publish and the release environment, with only contents: read and id-token: write', () => {
      expect(registry?.needs).toEqual(['plan', 'publish']);
      expect(registry?.environment).toMatchObject({ name: 'release' });
      expect(registry?.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    });

    it('holds no secret and signs in with GitHub OIDC only', () => {
      const text = JSON.stringify(registry);
      expect(text).not.toMatch(/secrets\./);
      const logins = steps.flatMap((s) => [...(s.run ?? '').matchAll(/"\$publisher" login (\S+)/g)]);
      expect(logins.map((m) => m[1])).toEqual(['github-oidc']);
      expect(text).not.toMatch(/--token/);
    });

    it('checks server.json, then the listing, then downloads, verifies and only then signs in and publishes', () => {
      const at = (re: RegExp) => steps.findIndex((s) => re.test(`${s.uses ?? ''} ${s.run ?? ''}`));
      const order = [
        at(/server\.json\?ref=/),
        at(/all\(\.packages\[\]; \.version == \$v\)/),
        at(/\/versions\/\$\{VERSION\}/),
        at(/sigstore\/cosign-installer@/),
        at(/sha256sum -c --strict/),
        at(/login github-oidc/),
      ];
      expect(order.every((i) => i > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      const download = named('Download and verify mcp-publisher').run ?? '';
      expect(download.indexOf('sha256sum -c')).toBeLessThan(download.indexOf('cosign verify-blob'));
      expect(download.indexOf('cosign verify-blob')).toBeLessThan(download.indexOf('tar -xzf'));
      expect(download).toContain(
        '--certificate-identity "https://github.com/modelcontextprotocol/registry/.github/workflows/release.yml@refs/tags/${MCP_PUBLISHER_VERSION}"',
      );
      expect(download).toContain('--certificate-oidc-issuer https://token.actions.githubusercontent.com');
      // every step after the listing check is skipped when the version is already listed
      for (const s of steps.slice(at(/\/versions\/\$\{VERSION\}/) + 1)) {
        expect(s.if, s.run ?? s.uses).toBe("steps.listed.outputs.listed == 'false'");
      }
    });

    function sh(script: string | undefined, env: Record<string, string>, stubs: Record<string, string> = {}) {
      const dir = mkdtempSync(join(tmpdir(), 'registry-'));
      const bin = join(dir, 'stub-bin');
      mkdirSync(bin);
      for (const [name, body] of Object.entries(stubs)) {
        writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      }
      if (script === undefined) throw new Error('no script');
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        env: {
          PATH: `${bin}:${process.env['PATH']}`,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: join(dir, 'output'),
          GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
          SERVER_NAME: 'io.github.mhidalgo-lab/relic-bridge',
          REGISTRY_URL: 'https://registry.example',
          VERSION: '1.2.3',
          ...env,
        },
        encoding: 'utf8',
        cwd: dir,
      });
      const read = (f: string) => {
        try {
          return readFileSync(join(dir, f), 'utf8');
        } catch {
          return '';
        }
      };
      return { ...result, dir, read };
    }

    describe('server.json matches the release', () => {
      const run = (serverJson: object) => {
        const s = named('server.json matches the release');
        const dir = mkdtempSync(join(tmpdir(), 'registry-json-'));
        writeFileSync(join(dir, 'server.json'), JSON.stringify(serverJson));
        return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', s.run as string], {
          env: { ...process.env, VERSION: '1.2.3', SERVER_NAME: 'io.github.mhidalgo-lab/relic-bridge' },
          encoding: 'utf8',
          cwd: dir,
        });
      };
      const good = {
        name: 'io.github.mhidalgo-lab/relic-bridge',
        version: '1.2.3',
        packages: [{ identifier: 'relic-bridge', version: '1.2.3' }],
      };

      it('passes for the release version', () => {
        expect(run(good).status).toBe(0);
      });

      it.each([
        ['top-level version', { ...good, version: '1.2.2' }],
        ['package version', { ...good, packages: [{ identifier: 'relic-bridge', version: '1.2.2' }] }],
        ['no packages', { ...good, packages: [] }],
        ['name', { ...good, name: 'io.github.someone/relic-bridge' }],
      ])('fails on a different %s', (_what, json) => {
        const r = run(json);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/does not describe/);
      });

      it('the repository server.json passes for its own version', () => {
        const own = JSON.parse(readFileSync(new URL('../../server.json', import.meta.url), 'utf8')) as {
          version: string;
        };
        const s = named('server.json matches the release');
        const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', s.run as string], {
          env: { ...process.env, VERSION: own.version, SERVER_NAME: 'io.github.mhidalgo-lab/relic-bridge' },
          encoding: 'utf8',
          cwd: new URL('../..', import.meta.url).pathname,
        });
        expect(r.status).toBe(0);
      });
    });

    describe('already listed? (stub curl)', () => {
      const listed = named('Already listed?');
      const curl = (code: string) =>
        `echo "$@" >> "$RUNNER_TEMP/calls"; while [[ $# -gt 0 ]]; do [[ "$1" == --output ]] && { echo '{}' > "$2"; }; shift; done; printf '${code}'`;

      it('a listed version (rerun) is a notice and a success, and nothing is published', () => {
        const r = sh(listed?.run, {}, { curl: curl('200') });
        expect(r.status).toBe(0);
        expect(r.read('output')).toBe('listed=true\n');
        expect(r.stdout).toMatch(/::notice::.*already listed/);
        expect(r.read('summary.md')).toMatch(/already listed/);
        expect(r.read('calls')).toContain(
          'https://registry.example/v0/servers/io.github.mhidalgo-lab%2Frelic-bridge/versions/1.2.3',
        );
      });

      it('a missing version goes on to publish', () => {
        const r = sh(listed?.run, {}, { curl: curl('404') });
        expect(r.status).toBe(0);
        expect(r.read('output')).toBe('listed=false\n');
      });

      it('any other answer fails the job', () => {
        const r = sh(listed?.run, {}, { curl: curl('503') });
        expect(r.status).toBe(1);
        expect(r.read('output')).toBe('');
        expect(r.stdout).toMatch(/unexpected HTTP 503/);
      });
    });

    describe('download and verify mcp-publisher (stub curl, cosign, tar)', () => {
      const download = named('Download and verify mcp-publisher');
      const ARCHIVE = 'pretend archive\n';
      // curl writes ARCHIVE (or a tampered copy) to whatever --output names.
      const curl = (body: string) =>
        `while [[ $# -gt 0 ]]; do [[ "$1" == --output ]] && printf '%s' '${body}' > "$2"; shift; done`;
      const record = (name: string, exit = 0) => `echo "${name} $*" >> "$RUNNER_TEMP/calls"; exit ${exit}`;
      const env = (digest: string) => ({ MCP_PUBLISHER_VERSION: 'v1.8.23', MCP_PUBLISHER_SHA256: digest });
      const realDigest = (): string => {
        const r = spawnSync('bash', ['-c', `printf '%s' '${ARCHIVE}' | sha256sum | cut -d' ' -f1`], {
          encoding: 'utf8',
        });
        return r.stdout.trim();
      };

      it('extracts and runs the binary only after the digest and the Sigstore bundle pass', () => {
        const r = sh(download?.run, env(realDigest()), {
          curl: curl(ARCHIVE),
          cosign: record('cosign'),
          tar: `${record('tar').replace(/; exit 0$/, '')}; printf '#!/bin/bash\\necho mcp-publisher 1.8.23\\n' > "$RUNNER_TEMP/bin/mcp-publisher"; chmod +x "$RUNNER_TEMP/bin/mcp-publisher"`,
        });
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
        const calls = r.read('calls').split('\n').filter(Boolean);
        expect(calls.map((c) => c.split(' ')[0])).toEqual(['cosign', 'tar']);
        expect(calls[0]).toContain('verify-blob --bundle mcp-publisher_linux_amd64.tar.gz.sigstore.json');
        expect(calls[0]).toContain('release.yml@refs/tags/v1.8.23');
      });

      it('a tampered archive fails before cosign, tar or the binary', () => {
        const r = sh(download?.run, env(realDigest()), {
          curl: curl('tampered archive\n'),
          cosign: record('cosign'),
          tar: record('tar'),
        });
        expect(r.status).not.toBe(0);
        expect(r.read('calls')).toBe('');
      });

      it('an archive the Sigstore bundle does not vouch for is never extracted', () => {
        const r = sh(download?.run, env(realDigest()), {
          curl: curl(ARCHIVE),
          cosign: record('cosign', 1),
          tar: record('tar'),
        });
        expect(r.status).not.toBe(0);
        expect(r.read('calls')).toMatch(/^cosign /);
        expect(r.read('calls')).not.toMatch(/^tar /m);
      });

      it('refuses a malformed publisher version before downloading', () => {
        const r = sh(
          download?.run,
          { ...env(realDigest()), MCP_PUBLISHER_VERSION: 'latest' },
          {
            curl: record('curl'),
          },
        );
        expect(r.status).toBe(1);
        expect(r.read('calls')).toBe('');
      });
    });
  });
});
