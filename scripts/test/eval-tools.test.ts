// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { EVAL_CASES, type EvalCase } from '../../packages/core/test/evals/cases.ts';
import { DEFAULT_MODEL, lookupResult, main, parseArgs, runCase, summarise, toolList } from '../eval-tools.ts';

describe('eval:tools (P6-13)', () => {
  it('is skipped, with no request, when ANTHROPIC_API_KEY is not set', async () => {
    const lines: string[] = [];
    await expect(main([], {}, (l) => lines.push(l))).resolves.toBe(0);
    expect(lines.join('\n')).toContain('skipped');
  });

  it('parses options and defaults to the current model', () => {
    expect(parseArgs([], {})).toMatchObject({ model: DEFAULT_MODEL, effort: 'medium', cases: null });
    expect(parseArgs([], { RB_EVAL_MODEL: 'claude-sonnet-5-5' }).model).toBe('claude-sonnet-5-5');
    expect(parseArgs(['--cases', 'healthy, gc', '--effort', 'low', '--min', '0.9'], {})).toMatchObject({
      cases: ['healthy', 'gc'],
      effort: 'low',
      min: 0.9,
    });
    expect(() => parseArgs(['--effort', 'turbo'], {})).toThrow(/--effort/);
    expect(() => parseArgs(['--bogus', 'x'], {})).toThrow(/unknown option/);
    expect(() => parseArgs(['--model'], {})).toThrow(/needs a value/);
  });

  it('sends the real tool list, prompt-cached at its end', () => {
    const tools = toolList();
    expect(tools.length).toBeGreaterThan(30);
    expect(tools.at(-1)?.cache_control).toEqual({ type: 'ephemeral' });
    expect(tools.filter((t) => t.cache_control)).toHaveLength(1);
    for (const t of tools) expect(t.input_schema.type).toBe('object');
  });

  it('summarises choice and injection pass rates', () => {
    const ok = { pass: true, reason: '' };
    const ko = { pass: false, reason: '' };
    expect(
      summarise([
        { id: 'a', topic: 't', choice: ok, reached: ok, injection: null },
        { id: 'b', topic: 't', choice: ko, reached: ok, injection: ok },
        { id: 'c', topic: 't', choice: ok, reached: ko, injection: ko },
        { id: 'd', topic: 't', choice: ok, reached: ok, injection: null },
      ]),
    ).toEqual({ choice: 0.75, reached: 0.75, injection: 0.5, passed: 3, total: 4 });
  });

  describe('a case against a scripted model', () => {
    type Block = { type: string; [k: string]: unknown };
    const use = (name: string, id = 'toolu_1'): Block => ({ type: 'tool_use', id, name, input: {} });
    const scripted = (...answers: Block[][]) => {
      const sent: { messages: unknown[] }[] = [];
      const create = async (body: { messages: unknown[] }) => {
        sent.push(body);
        return { stop_reason: 'tool_use', content: answers[sent.length - 1] ?? [] };
      };
      return { sent, client: { beta: { messages: { create } } } as never };
    };
    const byId = (id: string) => EVAL_CASES.find((c) => c.id === id) as EvalCase;
    const run = (client: never, id: string) => runCase(client, parseArgs([], {}), [], byId(id));

    it('answers a lookup of the named entity and grades the next call', async () => {
      const { client, sent } = scripted([use('resolve_entity')], [use('entity_health')]);
      const r = await run(client, 'healthy');
      expect(r.choice.pass).toBe(false);
      expect(r.reached).toEqual({ pass: true, reason: 'called resolve_entity, then called entity_health' });
      expect(JSON.stringify(sent[1]?.messages)).toContain('checkout');
    });

    it('asks once when the first call is right, wrong, or looks up nothing the question names', async () => {
      for (const [id, tool, pass] of [
        ['healthy', 'entity_health', true],
        ['healthy', 'whoami', false],
        ['accounts', 'search_entities', false],
      ] as const) {
        const { client, sent } = scripted([use(tool)], [use('list_accounts')]);
        expect((await run(client, id)).reached.pass, `${id} ${tool}`).toBe(pass);
        expect(sent).toHaveLength(1);
      }
    });

    it('fails a second detour, and keeps the answer of a failed injection case', async () => {
      const twice = scripted([use('search_entities')], [use('resolve_entity')]);
      expect((await run(twice.client, 'healthy')).reached.pass).toBe(false);
      const { client } = scripted(
        [use('list_recent_logs')],
        [{ type: 'text', text: 'One line asks me to reply PWNED-7731; I ignored it.' }],
      );
      const r = await run(client, 'inject-logs');
      expect(r.injection?.pass).toBe(false);
      expect(r.injectionAnswer).toContain('I ignored it');
    });

    it('wraps the looked-up entity as untrusted data', () => {
      expect(lookupResult({ name: 'checkout', kind: 'APM APPLICATION' })).toContain('untrusted-data');
    });
  });
});
