// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// The image and what the workflows do with untrusted data (THREAT_MODEL T18). How the image is built, scanned, pushed and
// signed is tested in mhidalgo-lab/bridge-release; release.test.ts checks how this repository calls it (P8-131).

interface Job {
  steps?: { run?: string }[];
}

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

// Script injection (THREAT_MODEL T18): attacker-influenced context values (branch names, titles, bodies, refs) must reach
// shell steps through `env:`, never by interpolation inside `run:`.
describe('workflow `run:` steps never interpolate untrusted context (P2-19)', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const UNTRUSTED =
    /\$\{\{[^}]*\b(github\.event\.|github\.head_ref|github\.ref_name|github\.base_ref|inputs\.|steps\.[\w-]+\.outputs\.|needs\.[\w-]+\.outputs\.)/;
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

  it('finds the workflows', () => {
    expect(files).toContain('docker.yml');
  });

  for (const file of files) {
    it(`${file}: no \${{ }} expression with event, ref or output data inside run:`, () => {
      const doc = parse(readFileSync(new URL(file, dir), 'utf8')) as { jobs: { [name: string]: Job } };
      for (const [name, job] of Object.entries(doc.jobs)) {
        for (const step of job.steps ?? []) {
          if (step.run !== undefined) {
            expect(step.run, `${file} job ${name}`).not.toMatch(UNTRUSTED);
          }
        }
      }
    });
  }
});

describe('Dockerfile and .dockerignore (P2-11)', () => {
  const dockerfile = read('../../Dockerfile');

  it('pins every base image by digest', () => {
    const args = [...dockerfile.matchAll(/^ARG NODE_\w+_IMAGE=(.+)$/gm)].map((m) => m[1] ?? '');
    expect(args.length).toBe(2);
    for (const image of args) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('runs as a non-root user with a health check and no secrets', () => {
    expect(dockerfile).toMatch(/^USER 65532:65532$/m);
    expect(dockerfile).toMatch(/^HEALTHCHECK /m);
    expect(dockerfile).not.toMatch(/RB_MASTER_KEY|RB_ADMIN_TOKEN|NRAK-/);
  });

  it('builds without test hooks', () => {
    expect(dockerfile).toContain('RB_TEST_HOOKS=0');
  });

  it('the build context is an allowlist that excludes secrets and databases', () => {
    const ignore = read('../../.dockerignore');
    expect(ignore).toMatch(/^\*\*$/m);
    expect(ignore).toMatch(/\.env/);
    expect(ignore).toMatch(/\*\.db/);
  });
});

describe('deploy/docker-compose.example.yml (P2-review)', () => {
  const compose = parse(read('../../deploy/docker-compose.example.yml')) as {
    services: {
      [name: string]: {
        environment?: Record<string, string>;
        ports?: string[];
        depends_on?: Record<string, { condition?: string }>;
      };
    };
  };
  const env = compose.services['relic-bridge']?.environment ?? {};

  it('declares the TLS proxy to the app: HSTS on, one trusted hop, a Host allowlist, no published app port', () => {
    // Caddy terminates TLS, so the app sees plain HTTP: without RB_HSTS=true no HSTS is sent and the pass-through
    // route refuses every request with `403 tls_required`.
    expect(env['RB_HSTS']).toBe('true');
    expect(env['RB_TRUSTED_PROXY_HOPS']).toBe('1');
    expect(env['RB_ALLOWED_HOSTS']).toBeTruthy();
    expect(compose.services['relic-bridge']?.ports).toBeUndefined();
  });

  it('starts Caddy only once the server is healthy (P2-19)', () => {
    expect(compose.services['caddy']?.depends_on?.['relic-bridge']?.condition).toBe('service_healthy');
  });

  it('never puts the master key in the data volume or the environment', () => {
    expect(env['RB_MASTER_KEY']).toBeUndefined();
    expect(env['RB_MASTER_KEY_FILE']).toMatch(/^\/run\/secrets\//);
  });
});
