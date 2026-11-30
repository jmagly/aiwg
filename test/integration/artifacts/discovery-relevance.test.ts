import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildIndex } from '../../../src/artifacts/index-builder.js';
import { parseDiscoveryRelevanceJsonl } from '../../../src/artifacts/discovery-eval.js';
import { syncFortemiCoreIndex } from '../../../src/artifacts/fortemi-core-sync.js';
import { discoverCapability } from '../../../src/artifacts/query-engine.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const nearMiss = JSON.parse(fs.readFileSync(
  path.join(repoRoot, 'test/fixtures/artifacts/discovery-near-miss-ranking.json'), 'utf8',
));
const queries = parseDiscoveryRelevanceJsonl(fs.readFileSync(
  path.join(repoRoot, 'test/fixtures/artifacts/discovery-relevance.jsonl'), 'utf8',
)).filter(query => /^(3067|3859|4034)-/.test(query.id));

describe('plain-language discovery relevance against shipped skills and competing hits (#3067)', () => {
  let tmp: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-discovery-relevance-'));
    vi.stubEnv('XDG_DATA_HOME', path.join(tmp, 'xdg'));
    vi.stubEnv('AIWG_ROOT', tmp);
    // Keep real metadata for the owning skills and the competing hits from
    // #3067. Do not copy the entire documentation/schema corpus into this test.
    const sources = [
      ...['address-issues', 'issue-planner', 'artifact-orchestration', 'artifact-lookup',
        'flow-architecture-evolution', 'flow-inception-to-elaboration'].map(
        name => `agentic/code/frameworks/sdlc-complete/skills/${name}/SKILL.md`,
      ),
      ...['new-project', 'add-template', 'steward', 'aiwg-issue',
        'config-validator', 'feedback', 'checkpoint', 'add-agent', ...fs.readdirSync(path.join(
          repoRoot, 'agentic/code/addons/aiwg-utils/skills',
        )).filter(name => name.startsWith('aiwg-regenerate'))].map(
        name => `agentic/code/addons/aiwg-utils/skills/${name}/SKILL.md`,
      ),
      'agentic/code/addons/schema-governance/skills/schema-author/SKILL.md',
      'agentic/code/addons/dataset-intelligence/skills/dataset-ingest/SKILL.md',
      'agentic/code/addons/nlp-prod/skills/prompt-engineer/SKILL.md',
      'agentic/code/addons/nlp-prod/agents/prompt-engineer.md',
      'agentic/code/addons/testing-quality/skills/flaky-fix/SKILL.md',
      'agentic/code/addons/aiwg-utils/rules/skill-discovery.md',
      'agentic/code/frameworks/ux-complete/skills/flow-ux-studio/SKILL.md',
      'agentic/code/frameworks/ux-complete/skills/ux-quickref/SKILL.md',
      'agentic/code/frameworks/ux-complete/agents/ux-studio-orchestrator.md',
      'agentic/code/addons/agent-loop/schemas/checkpoint.yaml',
      'agentic/code/addons/dataset-intelligence/schemas/dataset-workflow-handoff.v1.schema.json',
    ];
    for (const source of sources) {
      const target = path.join(tmp, source);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, source), target);
    }
    expect(queries).toHaveLength(7);
    await buildIndex(tmp, { graph: 'framework', force: true });
    syncFortemiCoreIndex(tmp, { graph: 'framework' });
  }, 60_000);

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  for (const backend of ['local', 'fortemi-core'] as const) {
    it.each(nearMiss.requests)(
      `${backend}: $query ($typeFilter) ranks $expected first (#4598)`, async ({ query, typeFilter, expected }) => {
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
          await discoverCapability(tmp, { phrase: query, typeFilter, backend, limit: 3, json: true });
          const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
          expect(result.results[0].name).toBe(expected);
          if (typeFilter) expect(result.results.every((item: { type: string }) => typeFilter.includes(item.type))).toBe(true);
        } finally {
          output.mockRestore();
        }
      },
    );

    it.each(['prepare a design handoff', 'prepare a design handoff for the checkout flow'])(
      `${backend}: %s ranks UX Studio first (#4546)`, async phrase => {
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
          await discoverCapability(tmp, { phrase, backend, limit: 3, json: true });
          const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
          expect(result.results[0]).toMatchObject({ type: 'skill', name: 'flow-ux-studio' });
        } finally {
          output.mockRestore();
        }
      },
    );

    it.each(['prepare a handoff for a new session', 'handoff',
      'hand off to a new session', 'split this session', 'save my place',
      'create a checkpoint'])(`${backend}: %s ranks checkpoint first`, async phrase => {
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await discoverCapability(tmp, { phrase, backend, graph: 'framework', limit: 3, json: true });
        const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
        expect(result.results[0]).toMatchObject({ type: 'skill', name: 'checkpoint' });
      } finally {
        output.mockRestore();
      }
    });

    it.each(queries)(`${backend}: $query returns its owning skill in the top three`, async query => {
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await discoverCapability(tmp, {
          phrase: query.query, backend, graph: 'framework', limit: 3, json: true,
        });
        const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
        const ids = result.results.map((item: { type: string; name: string }) => `${item.type}:${item.name}`);
        expect(ids, query.notes).toEqual(expect.arrayContaining(query.relevant_ids));
      } finally {
        output.mockRestore();
      }
    });
  }
});
