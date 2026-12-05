// Provider bootstrap contracts: native Cursor MDC and shared AGENTS hooks.
import { afterEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { workerContextBootstrapStatus } from '../../../src/config/worker-context.js';
import { getProviderDefinition, getProviderArtifactPathStrings } from '../../../src/providers/provider-definitions.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
function setup(provider: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'worker-bootstrap-status-')); roots.push(dir);
  const paths = getProviderArtifactPathStrings(provider)!;
  for (const relative of [getProviderDefinition(provider)!.paths.kernelSkills, paths.rules, paths.behaviors]) {
    if (!relative) continue;
    const absolute = path.join(dir, relative);
    mkdirSync(absolute, { recursive: true });
    writeFileSync(path.join(absolute, 'fixture.md'), 'Synthetic kernel directory.');
  }
  const rules = path.join(dir, paths.rules);
  const extension = provider === 'cursor' ? '.mdc' : '.md';
  writeFileSync(path.join(rules, `RULES-INDEX${extension}`), `[policy](./policy${extension})\n[guide](https://example.invalid/guide.md)`);
  writeFileSync(path.join(rules, `policy${extension}`), 'Synthetic kernel policy.');
  return { dir, rules };
}

it('accepts native Cursor MDC without AGENTS.md', () => {
  const { dir } = setup('cursor');
  expect(workerContextBootstrapStatus({ workdir: dir, provider: 'cursor' })).toEqual({ present: true, missing: [] });
});

it.each(['missing-index', 'empty-index', 'missing-link', 'empty-link', 'md-index'])(
  'refuses an incomplete Cursor MDC bootstrap (%s)', defect => {
    const { dir, rules } = setup('cursor');
    const index = path.join(rules, 'RULES-INDEX.mdc');
    const policy = path.join(rules, 'policy.mdc');
    if (defect === 'missing-index' || defect === 'md-index') rmSync(index);
    if (defect === 'md-index') writeFileSync(path.join(rules, 'RULES-INDEX.md'), '[policy](./fixture.md)');
    if (defect === 'empty-index') writeFileSync(index, ' \n');
    if (defect === 'missing-link') rmSync(policy);
    if (defect === 'empty-link') writeFileSync(policy, ' \n');
    expect(workerContextBootstrapStatus({ workdir: dir, provider: 'cursor' })).toEqual({
      present: false, missing: ["rules index '.cursor/rules/RULES-INDEX.mdc' or linked rules"],
    });
  },
);

it.each(['codex', 'muse', 'devin'])('keeps %s AGENTS.md hooks mandatory and accepts complete hooks', provider => {
  const { dir } = setup(provider);
  expect(workerContextBootstrapStatus({ workdir: dir, provider }).missing).toEqual(['AGENTS.md rule sections']);
  writeFileSync(path.join(dir, 'AGENTS.md'), [
    '<!-- AIWG:rule-core:start -->Core<!-- AIWG:rule-core:end -->',
    `<!-- AIWG:rule-hook-${provider}:start -->`,
    `Read \`.${provider}/rules/RULES-INDEX.md\`.`,
    `<!-- AIWG:rule-hook-${provider}:end -->`,
  ].join('\n'));
  expect(workerContextBootstrapStatus({ workdir: dir, provider })).toEqual({ present: true, missing: [] });
});
