// Verifies the UX scaffold's portable process contract and corpus discovery.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { buildIndex } from '../../../src/artifacts/index-builder.js';
import { discoverCapability } from '../../../src/artifacts/query-engine.js';
import { frameworkRegistryId } from '../../../src/config/framework-aliases.js';

const root = path.resolve(import.meta.dirname, '../../..');
const bundle = 'agentic/code/frameworks/ux-complete';
const read = (relative: string) => fs.readFileSync(path.join(root, bundle, relative), 'utf8');
const flow = read('skills/flow-ux-studio/SKILL.md');
const agent = read('agents/ux-studio-orchestrator.md');
const map = read('skills/flow-ux-studio/references/tool-map.md');

describe('UX Complete scaffold contract', () => {
  it('declares only shipped entry points and uses the existing framework alias', () => {
    const manifest = JSON.parse(read('manifest.json'));
    expect(manifest).toMatchObject({ id: 'ux-complete', type: 'framework', modeAliases: ['ux'] });
    expect(manifest.capabilities).toContain('ux.copy');
    for (const id of manifest.capabilities) expect(read(`capabilities/${id}.yaml`)).toContain(`name: ${id}`);
    expect(manifest.skills).toContain('ux-handoff-index');
    expect(manifest.templates).toHaveLength(9);
    for (const template of manifest.templates) expect(read(`templates/${template}.md`)).toContain(`name: ${template}`);
    for (const skill of manifest.skills) expect(read(`skills/${skill}/SKILL.md`)).toContain(`name: ${skill}`);
    for (const name of manifest.agents) expect(read(`agents/${name}.md`)).toContain(`name: ${name}`);
    expect(frameworkRegistryId('ux')).toBe('ux-complete');
    expect(frameworkRegistryId('ux-complete')).toBe('ux-complete');
  });

  it('keeps the orchestrator provider-neutral and the flow available on all hosts', () => {
    const metadata = load(agent.split('---')[1]) as Record<string, unknown>;
    expect(metadata).toMatchObject({ model: 'sonnet', 'model-role': 'reasoning', 'model-tier': 'standard' });
    for (const source of [flow, agent, map, read('README.md'), read('skills/ux-quickref/SKILL.md')]) {
      expect(source).not.toMatch(/claude-sonnet-|codex exec|mcp__playwright|AskUserQuestion|plugins\/cache|\.aiwg\//);
    }
    expect(flow).toContain('platforms: [all]');
    expect(flow).toContain('aiwg artifacts path --json --check-write');
    expect(agent).toContain('aiwg models resolve');
    expect(agent).toContain('If this host or a subagent cannot spawn workers');
    expect(agent).toContain('pending gate');
  });

  it('preserves every source concern and reports unresolved work', () => {
    const ids = ['problem-framing', 'research', 'flows-ia', 'edge-states', 'visual-direction',
      'design-system', 'copy', 'wireframes', 'build', 'a11y-design', 'a11y-live', 'critique',
      'metrics', 'handoff', 'ethics'];
    for (const id of ids) {
      expect(map, id).toContain(`\`ux.${id}\``);
      expect(flow, id).toContain(`\`ux.${id}\``);
    }
    for (const issue of ['#4532', '#4533', '#4534', '#4535', '#4536', '#4537']) {
      expect(read('README.md')).toContain(issue);
    }
    expect(flow).toContain('unresolved IDs stay');
    expect(flow).toMatch(/Run the deterministic\s+checker/);
  });

  it('preserves tier omissions, review-only, explore ordering and repair limits', () => {
    for (let stage = 0; stage < 8; stage++) expect(flow).toContain(`### Stage ${stage}:`);
    expect(flow).toMatch(/quick[^\n]*\| 0, 3, 4, 5, 6, 7/);
    expect(flow).toContain('Review-only skips stage\n5 at every tier');
    expect(flow).toContain('Hold Gate B **after stage 6**');
    expect(flow).toContain('Gate B → final 4 → 7');
    expect(flow).toContain('Review-only explore skips prototype construction');
    expect(flow).toContain('rebuild and reverify before Gate C');
    expect(flow).toContain('after two failed\nrepair rounds stop');
    expect(flow).toContain('Static critique cannot substitute for live evidence');
  });

  it('holds each gate for an explicit human answer and records completeness gaps', () => {
    const gates = flow.split('## Gate interaction contract')[1];
    for (const gate of ['A — Scope', 'B — Direction', 'C — Sign-off']) expect(gates).toContain(gate);
    expect(gates).toContain('native question/elicitation tool actually callable');
    expect(gates).toContain('If none is available');
    expect(gates).toContain('then wait for the answer');
    expect(gates).toContain('tool cancellation, missing answer or model judgement cannot pass a gate');
    expect(gates).toContain('answer and date');
    expect(flow).toContain('Every required\nrecord must be nonempty');
    expect(flow).toContain('no blockers or missing evidence');
  });
});

describe('UX discovery against the shipped corpus', () => {
  let temporary: string;
  beforeAll(async () => {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-ux-discovery-'));
    vi.stubEnv('XDG_DATA_HOME', path.join(temporary, 'data'));
    vi.stubEnv('AIWG_ROOT', root);
    await buildIndex(root, { graph: 'framework', force: true, quiet: true });
  }, 60_000);
  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(temporary, { recursive: true, force: true });
  });

  it.each(['problem-framing', 'research', 'flows-ia', 'edge-states', 'visual-direction',
    'design-system', 'copy', 'wireframes', 'build', 'a11y-design', 'critique', 'metrics',
    'handoff', 'ethics'])('discovers the bundled default for ux.%s', async concern => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await discoverCapability(root, { phrase: `ux.${concern}`, backend: 'local', graph: 'framework', limit: 3, json: true });
      const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
      expect(result.results.map((item: { name: string }) => item.name)).toContain(`ux-${concern}`);
    } finally { output.mockRestore(); }
  });

  it('discovers every shipped UX stage template with the template type filter', async () => {
    const manifest = JSON.parse(read('manifest.json'));
    for (const name of manifest.templates) {
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await discoverCapability(root, { phrase: name, typeFilter: ['template'], backend: 'local',
          graph: 'framework', limit: 3, json: true });
        const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
        expect(result.results.map((item: { name: string }) => item.name)).toContain(name);
      } finally { output.mockRestore(); }
    }
  });

  it.each(['design this screen', 'ux review of', 'prepare a design handoff',
    'design and build this ui'])('finds both UX entry skills in the top three for "%s"', async phrase => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await discoverCapability(root, { phrase, backend: 'local', graph: 'framework', limit: 3, json: true });
      const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
      expect(result.results.map((item: { name: string }) => item.name))
        .toEqual(expect.arrayContaining(['ux-quickref', 'flow-ux-studio']));
    } finally { output.mockRestore(); }
  });

  it('discovers the browser-control live implementation by its own trigger', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await discoverCapability(root, { phrase: 'live ux check', backend: 'local', graph: 'framework', limit: 3, json: true });
      const result = JSON.parse(output.mock.calls.map(call => call[0]).join(''));
      expect(result.results.map((item: { name: string }) => item.name)).toContain('ux-live-verify');
    } finally { output.mockRestore(); }
  });
});
