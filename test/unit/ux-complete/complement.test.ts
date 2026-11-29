// Locks the sdlc-complete / ux-complete complement contract in source.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectUxHandoff } from '../../../src/artifacts/ux-handoff-index.js';

const root = path.resolve(import.meta.dirname, '../../..');
const ux = path.join(root, 'agentic/code/frameworks/ux-complete');
const sdlc = path.join(root, 'agentic/code/frameworks/sdlc-complete');
const read = (file: string) => fs.readFileSync(file, 'utf8');

const sdlcOffer = [
  path.join(sdlc, 'flows/capabilities/dualtrack-discovery-design.yaml'),
  path.join(sdlc, 'agents/ux-lead.md'),
  path.join(sdlc, 'agents/product-designer.md'),
  path.join(sdlc, 'skills/intake-start/SKILL.md'),
  path.join(sdlc, 'skills/intake-wizard/SKILL.md'),
  path.join(sdlc, 'skills/flow-iteration-dual-track/SKILL.md'),
];
const reviewers = ['ux-lead', 'product-designer', 'accessibility-specialist', 'frontend-specialist', 'react-expert'];

describe('sdlc and ux complement', () => {
  it('offers the studio flow for UI work only when ux-complete is installed', () => {
    for (const file of sdlcOffer) {
      const body = read(file);
      expect(body, file).toContain('flow-ux-studio');
      expect(body, file).toContain('install registry lists `ux` or `ux-complete`'.replaceAll('`', file.endsWith('.yaml') ? '' : '`'));
      expect(body, file).toContain('When those keys are absent');
      expect(body, file).not.toContain('agentic/code/frameworks/ux-complete');
      expect(body, file).not.toMatch(/\]\([^)]*ux-complete/);
    }
  });

  it('feeds a completed handoff into construction tasks and verify results into test evidence', () => {
    const build = read(path.join(sdlc, 'skills/flow-guided-implementation/SKILL.md'));
    const tests = read(path.join(sdlc, 'skills/flow-test-strategy-execution/SKILL.md'));
    const handoff = read(path.join(ux, 'templates/ux-07-handoff-template.md'));
    const verify = read(path.join(ux, 'templates/ux-06-verify-template.md'));
    expect(build).toContain('07-handoff.md');
    expect(build).toContain('A pending handoff is not a task source');
    expect(build).toContain('When those keys are absent');
    expect(tests).toContain('06-verify.md');
    expect(tests).toContain('Pending or blocked verification is a gap, not a pass');
    expect(handoff).toContain('flow-guided-implementation');
    expect(handoff).toContain('A pending handoff is not a task source');
    expect(verify).toContain('test evidence');
    expect(verify).toContain('When those keys are absent');
  });

  it('reuses sdlc reviewers without shipping duplicate agents', () => {
    const manifest = JSON.parse(read(path.join(ux, 'manifest.json')));
    expect(manifest.agents).toEqual(['ux-studio-orchestrator']);
    expect(fs.readdirSync(path.join(ux, 'agents')).filter(name => name.endsWith('.md'))).toEqual(['ux-studio-orchestrator.md']);
    for (const id of reviewers) {
      expect(fs.existsSync(path.join(ux, 'agents', `${id}.md`)), id).toBe(false);
      expect(fs.existsSync(path.join(sdlc, 'agents', `${id}.md`)), id).toBe(true);
    }
    for (const relative of ['skills/flow-ux-studio/SKILL.md', 'agents/ux-studio-orchestrator.md', 'skills/flow-ux-studio/references/tool-map.md', 'README.md']) {
      const body = read(path.join(ux, relative));
      for (const id of reviewers) expect(body, relative).toContain(id);
      expect(body, relative).toContain('When those keys are absent');
      expect(body, relative).not.toContain('agentic/code/frameworks/sdlc-complete');
      expect(body, relative).not.toMatch(/\.aiwg\//);
    }
  });

  it('launches stage 5 workers with aiwg models resolve and points the Blocking line at the shipped ux-live-verify skill', () => {
    const flow = read(path.join(ux, 'skills/flow-ux-studio/SKILL.md'));
    const stage = read(path.join(ux, 'templates/ux-05-build-template.md'));
    const verify = read(path.join(ux, 'templates/ux-06-verify-template.md'));
    expect(flow).toContain('aiwg models resolve');
    expect(stage).toContain('aiwg models resolve');
    expect(flow).not.toMatch(/claude-sonnet-|gpt-5|gemini-/);
    const blocking = verify.split('\n').filter(line => line.startsWith('Blocking:'));
    expect(blocking).toEqual(['Blocking: pending from ux-live-verify']);
    // ux-live-verify shipped in #4534; the verify template's Blocking line must name a real skill.
    expect(fs.existsSync(path.join(ux, 'skills/ux-live-verify/SKILL.md'))).toBe(true);
    const inspected = inspectUxHandoff({ '06-verify.md': verify });
    expect(inspected.gaps.some(gap => gap.includes('Blocking must be none'))).toBe(true);
  });
});
