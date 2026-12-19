// Keep user graph vocabulary searchable without changing capability discovery scores.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scoreEntryDetailed, tokenize } from '../../../src/artifacts/query-engine-scoring.js';
import { discoverCapability, queryIndex } from '../../../src/artifacts/query-engine.js';
import { getGraphIndexDir, loadUserGraphConfigs, type ArtifactIndex, type MetadataEntry } from '../../../src/artifacts/types.js';

const nouns = [
  'aiwg', 'skill', 'skills', 'agent', 'agents', 'command', 'commands',
  'rule', 'rules', 'schema', 'schemas', 'flow', 'flows', 'workflow', 'workflows',
  'template', 'templates', 'project',
];
let root: string;
const entry = (word: string, index: number, type = 'note'): MetadataEntry => ({
  path: `notes/${index}.md`, type, title: `Routing ${word}`, name: `note-${index}`,
  summary: 'Reference material.', tags: [], phase: '', created: '', updated: '',
  checksum: '', dependencies: [], dependents: [],
});
function writeGraph(graph: string, type = 'note'): void {
  const entries = nouns.map((noun, index) => entry(noun, index, type));
  const index: ArtifactIndex = { version: '1.0.0', builtAt: '2026-01-01T00:00:00Z', buildTimeMs: 1,
    entries: Object.fromEntries(entries.map(item => [item.path, item])) };
  const directory = getGraphIndexDir(root, graph);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'metadata.json'), JSON.stringify(index));
}
function response() {
  return JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]));
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-query-meta-nouns-'));
  for (const key of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) {
    vi.stubEnv(key, path.join(root, key));
  }
  for (const key of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR']) vi.stubEnv(key, '');
  vi.stubEnv('AIWG_ROOT', root);
  fs.mkdirSync(path.join(root, '.aiwg'), { recursive: true });
  fs.writeFileSync(path.join(root, '.aiwg/aiwg.config'), JSON.stringify({
    index: { graphs: { notes: { scanDirs: ['notes'], extensions: ['.md'] } } },
  }));
  loadUserGraphConfigs(root);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.each(['notes', 'project'])('metadata queries in the %s graph', graph => {
  it.each(nouns)('treats %s as content', async noun => {
    writeGraph(graph);
    await queryIndex(root, { text: noun }, { graph, backend: 'local', json: true });
    expect(response().mode).toBe('metadata');
    const expected = nouns.map((word, index) => ({ word, index }))
      .filter(({ word }) => word.replace(/s$/, '') === noun.replace(/s$/, ''))
      .map(({ index }) => `notes/${index}.md`);
    expect(response().results.map((item: { path: string }) => item.path).sort()).toEqual(expected.sort());
  });
});

describe('capability discovery compatibility', () => {
  it.each(nouns)('keeps the previous empty ranking for the bare noun %s', async phrase => {
    writeGraph('framework', 'skill');
    await discoverCapability(root, { phrase, graph: 'framework', backend: 'local', noBuild: true, json: true, offline: true });
    expect(response().results).toEqual([]);
    expect(response().diagnostics.content_tokens).toEqual([]);
  });

  it.each(nouns)('keeps the previous routing ranking and scores with %s', async noun => {
    writeGraph('framework', 'skill');
    await discoverCapability(root, { phrase: `routing ${noun}`, graph: 'framework', backend: 'local',
      noBuild: true, json: true, offline: true, limit: 30 });
    expect(response().results.map((item: { name: string; score: number }) => [item.name, item.score]))
      .toEqual(nouns.map((_, index) => [`note-${index}`, 0.9]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    expect(response().diagnostics.content_tokens).toEqual(['routing']);
  });
});


describe('tokenizer context isolation', () => {
  it('drops grammatical filler in both contexts while retaining content nouns for graph queries', () => {
    const phrase = 'please find the agents and templates for my project';
    expect(tokenize(phrase, { capabilityQuery: false })).toEqual(['agent', 'template', 'project']);
    expect(tokenize(phrase, { capabilityQuery: true })).toEqual([]);
  });

  it('keeps cached fields and trigger credits isolated across alternating query contexts', () => {
    const item = { ...entry('agents', 0, 'skill'), triggers: ['routing agents', 'agents routing'] };
    const content = { capabilityQuery: false };
    const discovery = { capabilityQuery: true };
    const expected = scoreEntryDetailed(item, 'routing agents', content);
    for (let i = 0; i < 2; i++) {
      const result = scoreEntryDetailed(item, 'routing agents', discovery);
      expect(result.diagnostic.content_tokens).toEqual(['routing']);
      expect(result.diagnostic.matches[0].matched_tokens).toEqual(['routing']);
      expect(scoreEntryDetailed(item, 'routing agents', content)).toEqual(expected);
    }
    expect(expected.diagnostic.content_tokens).toEqual(['routing', 'agent']);
    expect(expected.diagnostic.matches[0].matched_tokens).toEqual(['routing', 'agent']);
  });
});
