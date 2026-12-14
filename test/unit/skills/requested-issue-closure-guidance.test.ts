// Guards requested-issue closure policy at the rule, audit, skill and PR boundaries.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const addon = 'agentic/code/addons/aiwg-utils';
const sdlc = 'agentic/code/frameworks/sdlc-complete/skills';
const read = (file: string) => readFileSync(file, 'utf8');
const address = read(`${sdlc}/address-issues/SKILL.md`);
const closure = read(`${sdlc}/address-issues/references/issue-closure.md`);
const section = (text: string, start: string, end: string) => text.split(start)[1].split(end)[0];

describe('requested issue closure guidance (#4994)', () => {
  it.each([
    `${addon}/rules/human-authorization.md`,
    `${addon}/rules/human-authorization-guidance.md`,
    `${addon}/rules/delivery-policy.md`,
    `${sdlc}/address-issues/SKILL.md`,
    `${sdlc}/issue-close/SKILL.md`,
    `${sdlc}/issue-update/SKILL.md`,
    `${sdlc}/issue-sync/SKILL.md`,
    `${sdlc}/issue-auto-sync/SKILL.md`,
    `${addon}/skills/aiwg-pr/SKILL.md`,
    'docs/configuration/aiwg-config.md',
  ])('%s binds automatic closure to requested, checked work and retains blockers', file => {
    const text = read(file).replace(/\s+/g, ' ');
    expect(text).toContain('auto_close_issues');
    expect(text).toMatch(/only requested issues|only for requested issues|Close only requested issues/);
    expect(text).toContain('merged and checked');
    expect(text).toMatch(/off[^.\n]*(?:confirm|confirmation)|setting off[^.\n]*confirm/i);
    expect(text).toContain('blocks_automation');
    expect(text).toContain('human questions');
    expect(text).toContain('`Closes #N`');
    expect(text).toContain('`Refs #N`');
  });

  it.each([
    ['Requested + setting on + merged and checked', 'Close without another question'],
    ['Unrequested + setting on', 'Report and ask; leave open'],
    ['Unrequested Phase 1 audit finding + setting on', 'Report and ask; do not route to Phase 3.5'],
    ['Requested + setting off', 'Confirm every closure'],
    ['Requested + closed + needs work', 'Reopen and comment why'],
    ['Requested + setting on + unresolved `blocks_automation` label', 'Leave open; report blocker'],
    ['Requested + setting on + unresolved human question', 'Leave open; seek answer'],
  ])('%s => %s', (scenario, action) => {
    expect(closure).toContain(`| ${scenario} | ${action} |`);
  });

  it('defines named/filter scope and excludes incidental discovery or filing', () => {
    for (const file of [`${addon}/rules/human-authorization.md`, `${addon}/rules/delivery-policy.md`]) {
      const text = read(file);
      expect(text).toMatch(/named by the user or matching their filter/);
      expect(text).toMatch(/discovered\/filed issues are excluded|discovered or filed along the way are outside the request/i);
    }
    const audit = section(address, '### Phase 1:', '### Phase 2:');
    expect(audit).toContain('record requested issues');
    expect(audit).toContain('do not close or route it to Phase 3.5');
    expect(audit).toContain('report the issue and ask before adding it');
    expect(audit).toContain('route only a requested issue');
    expect(read(`${sdlc}/issue-audit/SKILL.md`)).toContain('An audit request authorizes reporting, not implementation or closure');
  });

  it('keeps Phase 3.5 merge, verification, CI, blocker and objection gates', () => {
    const phase = section(address, '### Phase 3.5:', '### Phase 4:');
    for (const required of ['only requested issues', 'blocks_automation', 'human questions',
      'setting off requires confirmation', 'Confirm merge state', 'Re-run verification',
      'after required CI and closure gates pass', 'issue-close', 'reopen the requested issue if closed, comment why',
      'Honor the objection window', 'never auto-close']) expect(phase).toContain(required);
    expect(phase).toContain('Exit `4`');
    expect(phase).toContain('never assuming the merge');
    expect(address).not.toContain('either close (if no review gate)');
  });

  it('prevents closing keywords from bypassing post-merge checks or expanding scope', () => {
    for (const file of [`${addon}/rules/delivery-policy.md`, `${addon}/skills/aiwg-pr/SKILL.md`,
      `${addon}/templates/pull-requests/description.md`, `${sdlc}/pr-review/SKILL.md`]) {
      const text = read(file);
      expect(text).toContain('requested');
      expect(text).toContain('`Refs #N`');
      expect(text).toContain('post-merge checks');
    }
    expect(closure).toContain('`Closes: <owner>/<repo>#<N>`');
    expect(closure).toContain('`Fixes` and `Resolves` carry the same closure gates');
    expect(closure).toContain('even if a HITL receipt exists');
    expect(read(`${sdlc}/issue-close/SKILL.md`)).toContain('never bypasses requested scope');
  });

  it('describes the same limited permission in config tooling without changing the default', () => {
    const schema = JSON.parse(read('vscode-extension/schemas/aiwg.config.v1.json'));
    const description = schema.properties.delivery.properties.auto_close_issues.description;
    for (const phrase of ['only requested issues', 'merged and checked', 'confirm every closure',
      'blocks_automation', 'human questions', 'Refs #N', 'Default true']) expect(description).toContain(phrase);
    expect(read('src/config/aiwg-config.ts')).toContain('Permit closing only requested issues after merged fixes pass checks');
    expect(read('src/config/aiwg-config.ts')).toContain('auto_close_issues: delivery?.auto_close_issues ?? true');
    expect(read('tools/agents/providers/claude-pr-steward.mjs')).toContain('only requested issues after the fix is merged and checked');
  });
});
