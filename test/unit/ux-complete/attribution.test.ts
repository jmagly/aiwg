// Attribution and boundary checks for adapted UX defaults. No network and no plugin caches.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { load } from 'js-yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const bundle = path.join(root, 'agentic/code/frameworks/ux-complete');
const read = (relative: string) => fs.readFileSync(path.join(bundle, relative), 'utf8');
const notice = read('NOTICE');
const concerns = ['problem-framing', 'research', 'flows-ia', 'edge-states', 'visual-direction',
  'design-system', 'copy', 'wireframes', 'build', 'a11y-design', 'critique', 'metrics', 'handoff', 'ethics'];

const sources: Record<string, { license: string; changed: boolean; original: boolean }> = {
  'ux-problem-framing': { license: 'CC0 1.0', changed: false, original: false },
  'ux-research': { license: 'Apache-2.0', changed: true, original: false },
  'ux-flows-ia': { license: 'CC0 1.0', changed: false, original: false },
  'ux-edge-states': { license: 'Apache-2.0', changed: true, original: false },
  'ux-visual-direction': { license: '', changed: false, original: true },
  'ux-design-system': { license: 'Apache-2.0', changed: true, original: false },
  'ux-copy': { license: 'Apache-2.0', changed: true, original: false },
  'ux-wireframes': { license: 'CC0 1.0', changed: false, original: false },
  'ux-build': { license: '', changed: false, original: true },
  'ux-a11y-design': { license: 'Apache-2.0', changed: true, original: false },
  'ux-critique': { license: 'Apache-2.0', changed: true, original: false },
  'ux-metrics': { license: 'CC0 1.0', changed: false, original: false },
  'ux-handoff': { license: 'Apache-2.0', changed: true, original: false },
  'ux-ethics': { license: 'CC0 1.0', changed: false, original: false },
};

function frontmatter(body: string): Record<string, unknown> {
  const match = body.match(/^---\n([\s\S]*?)\n---/);
  if (!match) throw new Error('missing frontmatter');
  return load(match[1]) as Record<string, unknown>;
}

describe('adapted UX defaults name their source', () => {
  it('credits every concern skill and keeps it inside the skill budget', () => {
    for (const concern of concerns) {
      const name = `ux-${concern}`;
      const body = read(`skills/${name}/SKILL.md`);
      const meta = frontmatter(body);
      const contract = load(read(`capabilities/ux.${concern}.yaml`)) as { spec: { description: string } };
      expect(meta.description, name).toBe(contract.spec.description);
      expect(String(meta.description).length, name).toBeLessThan(1536);
      expect(body.split('\n').length, name).toBeLessThan(300);
      expect(body, name).toContain('Source:');
      expect(body, name).toContain('$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE');
      expect(body, name).toContain('**quick**');
      expect(body, name).toContain('**full**');
      expect(notice, name).toContain(`\`${name}\``);
      const expected = sources[name];
      if (expected.original) {
        expect(body, name).toContain('original AIWG guidance');
        expect(body, name).toContain('call-only');
        expect(body, name).not.toContain('CC0 1.0');
        expect(body, name).not.toContain('Apache-2.0');
        expect(body, name).not.toContain('Changed:');
      } else {
        expect(body, name).toContain(expected.license);
        expect(body.includes('Changed:'), name).toBe(expected.changed);
        if (expected.license === 'CC0 1.0') expect(body, name).toContain('Ghaida Zahran');
        if (expected.changed) expect(body, name).toContain('Copyright Anthropic');
      }
    }
  });

  it('meets the NOTICE obligations for CC0 credit and Apache-2.0 redistribution', () => {
    expect(notice).toContain('CC0 1.0');
    expect(notice).toContain('Ghaida Zahran');
    expect(notice).toContain('courtesy');
    expect(notice).toContain('Apache-2.0 section 4(b)');
    expect(notice).toContain('Copyright Anthropic');
    expect(notice).toContain('4. Redistribution');
    expect(notice).toContain('END OF TERMS AND CONDITIONS');
    expect(notice).toContain('You must give any other recipients of the Work');
    for (const skill of ['research-synthesis', 'user-research', 'design-system', 'ux-copy',
      'accessibility-review', 'design-critique', 'design-handoff']) {
      expect(notice).toContain(skill);
    }
  });
});

describe('frontend-design stays call-only', () => {
  it('does not adapt frontend-design text into bundled skills', () => {
    const leftovers = ['CONNECTORS.md', 'argument-hint', 'pencil.dev', 'Required style block'];
    for (const concern of concerns) {
      const body = read(`skills/ux-${concern}/SKILL.md`);
      for (const leftover of leftovers) expect(body, concern).not.toContain(leftover);
      expect(body, concern).not.toContain('plugins/cache');
    }
    for (const name of ['ux-visual-direction', 'ux-build']) {
      const body = read(`skills/${name}/SKILL.md`);
      expect(body).toContain('does not copy');
      expect(body).toContain('frontend-design:frontend-design');
    }
  });

  it('requires call-only language wherever prose names frontend-design', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(target);
        else if (/\.(md|json)$/.test(entry.name)) files.push(target);
      }
    };
    walk(bundle);
    files.push(path.join(root, 'docs/frameworks/ux-complete/overview.md'));
    const prose = files.filter(file => fs.readFileSync(file, 'utf8').includes('frontend-design')
      && !file.endsWith('provider-implementations.json'));
    expect(prose.length).toBeGreaterThan(3);
    for (const file of prose) {
      expect(fs.readFileSync(file, 'utf8'), path.relative(root, file)).toContain('call-only');
    }
  });

  it('keeps research, ethics and handoff edges from over-claiming', () => {
    expect(read('skills/ux-research/SKILL.md')).toContain('Never invent interviews');
    const ethics = read('skills/ux-ethics/SKILL.md');
    expect(ethics).toContain('does not clear the design');
    expect(ethics).toContain('not human acceptance');
    const handoff = read('skills/ux-handoff/SKILL.md');
    expect(handoff).toContain('Do not claim the completeness');
    expect(handoff).toContain('Leave Gate C to the human');
    expect(read('skills/ux-build/SKILL.md')).toContain('Review-only never');
    expect(read('skills/ux-a11y-design/SKILL.md')).toContain('cannot be replaced by this checklist');
  });
});
