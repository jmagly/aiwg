// Exercises the UX provider seam offline; host fixtures never invoke a model or network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { buildOpsSchemaRegistry, validateOpsArtifact } from '../../../tools/validation/ops-template-conformance.mjs';
import { ImplementationUnavailableError, resolveImplementation, runCapability } from
  '../../../agentic/code/frameworks/ux-complete/scripts/capabilities.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const bundle = path.join(root, 'agentic/code/frameworks/ux-complete');
const read = (file: string) => fs.readFileSync(path.join(bundle, file), 'utf8');
const registry = JSON.parse(read('provider-implementations.json'));
const manifest = JSON.parse(read('manifest.json'));
const ids = ['problem-framing', 'research', 'flows-ia', 'edge-states', 'visual-direction',
  'design-system', 'copy', 'wireframes', 'build', 'a11y-design', 'critique', 'metrics', 'handoff', 'ethics']
  .map(id => `ux.${id}`);
const input = (tier = 'quick', artifact_path = '/fixture/03-direction.md') => ({
  brief: 'A saved-search screen for returning readers', tier, context: { sources: [] }, artifact_path,
});
const result = (value: ReturnType<typeof input>) => ({
  summary: 'Synthetic dispatch result, no UX validation claimed', artifact_path: value.artifact_path,
  evidence: ['fixture:approved-direction'], gaps: ['Live evidence requires ux.a11y-live'],
});
afterEach(() => vi.restoreAllMocks());

describe('UX capability contracts', () => {
  it('registers all 14 concerns against the existing strict OpsCapability schema', () => {
    const schemas = buildOpsSchemaRegistry(root);
    expect(schemas.registrationErrors).toEqual([]);
    expect(manifest.capabilities).toEqual(ids);
    expect(Object.keys(registry.implementations)).toEqual(ids);
    expect(manifest.configuration.providerImplementations).toBe('provider-implementations.json');
    for (const id of ids) {
      const contract = load(read(`capabilities/${id}.yaml`)) as any;
      expect(validateOpsArtifact(contract, { registry: schemas }).diagnostics, id).toEqual([]);
      expect(schemas.capabilities.get(id)).toBe(path.join(bundle, `capabilities/${id}.yaml`));
      expect(contract.metadata.annotations['overlap-rule'].length).toBeGreaterThan(30);
      const entry = registry.implementations[id];
      expect(contract.metadata.annotations['default-skill']).toBe(entry.skill);
      expect(manifest.skills).toContain(entry.skill);
      expect(read(`skills/${entry.skill}/SKILL.md`)).toContain(`name: ${entry.skill}`);
      expect(contract.spec.inputs.filter((item: any) => item.required).map((item: any) => item.name))
        .toEqual(['brief', 'tier', 'context', 'artifact_path']);
      expect(contract.spec.outputs.map((item: any) => item.name))
        .toEqual(['summary', 'artifact_path', 'evidence', 'gaps']);
    }
  });

  it.each(ids)('selects an exact callable provider for %s and the default otherwise', id => {
    const entry = registry.implementations[id];
    for (const tier of ['quick', 'standard', 'full']) {
      expect(resolveImplementation(id, { tier })).toMatchObject({ provider: 'aiwg', skill: entry.skill });
      for (const provider of entry.providers.filter((item: any) => item.tiers.includes(tier))) {
        expect(resolveImplementation(id, { tier, callableSkills: [provider.skill] }))
          .toMatchObject({ provider: provider.provider, skill: provider.skill });
      }
    }
  });

  it.each(['copy', 'critique', 'handoff'])('chooses a single tier-specific owner for %s', concern => {
    const callableSkills = registry.implementations[`ux.${concern}`].providers.map((item: any) => item.skill);
    expect(resolveImplementation(`ux.${concern}`, { tier: 'quick', callableSkills }).provider).toBe('design');
    for (const tier of ['standard', 'full']) {
      expect(resolveImplementation(`ux.${concern}`, { tier, callableSkills }).provider).toBe('intent');
    }
  });

  it('does not infer callability from plugin names, prefixes or installation', () => {
    for (const callableSkills of [[], ['intent'], ['design'], ['intent:*'], ['DESIGN:ux-copy']]) {
      expect(resolveImplementation('ux.copy', { callableSkills }).provider).toBe('aiwg');
    }
    expect(resolveImplementation('ux.a11y-live')).toBeNull();
    for (const id of ['unknown', '__proto__', 'constructor']) expect(resolveImplementation(id)).toBeNull();
    expect(() => resolveImplementation('ux.copy', { tier: 'fast' })).toThrow('Invalid UX tier');
    expect(() => resolveImplementation('ux.copy', { callableSkills: 'intent:*' })).toThrow('callableSkills');
    expect(() => resolveImplementation('ux.copy', { callableSkills: [''] })).toThrow('callableSkills');
  });
});

describe('UX host-hook dispatch and reporting', () => {
  it('reports the skill actually invoked, preserving reported gaps', async () => {
    const invokeSkill = vi.fn(async (_skill, value) => result(value));
    const report = await runCapability('ux.copy', input(), { callableSkills: ['design:ux-copy'], invokeSkill });
    expect(invokeSkill).toHaveBeenCalledOnce();
    expect(invokeSkill.mock.calls[0][0]).toBe('design:ux-copy');
    expect(report).toMatchObject({ status: 'executed', implementation: { provider: 'design', skill: 'design:ux-copy' } });
    expect(report.result.gaps).toEqual(['Live evidence requires ux.a11y-live']);
    expect(report.attempts.map((item: any) => item.status)).toEqual(['executed']);
  });

  it('falls through stale callability in order and records unavailable attempts', async () => {
    const value = input();
    const invokeSkill = vi.fn(async (skill, supplied) => {
      if (skill.includes(':')) {
        supplied.brief = 'must not reach fallback';
        throw new ImplementationUnavailableError('Skill surface no longer available');
      }
      expect(supplied.brief).toBe(value.brief);
      return result(supplied);
    });
    const report = await runCapability('ux.copy', value, {
      callableSkills: ['intent:articulate', 'design:ux-copy', 'design:ux-copy'], invokeSkill,
    });
    expect(invokeSkill.mock.calls.map(call => call[0])).toEqual(['design:ux-copy', 'intent:articulate', 'ux-copy']);
    expect(report.implementation.provider).toBe('aiwg');
    expect(report.attempts.map((item: any) => item.status)).toEqual(['unavailable', 'unavailable', 'executed']);
  });

  it('does not replay failed or malformed provider executions', async () => {
    for (const response of [new Error('Execution failed after work started'), {},
      { ...result(input()), artifact_path: '/wrong' }, { ...result(input()), evidence: [3] },
      { ...result(input()), gaps: null }, { ...result(input()), summary: '' }]) {
      const invokeSkill = vi.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
      });
      await expect(runCapability('ux.copy', input(), { callableSkills: ['design:ux-copy'], invokeSkill })).rejects.toThrow();
      expect(invokeSkill).toHaveBeenCalledOnce();
    }
  });

  it('rejects missing input, host, unknown concern and an unavailable default', async () => {
    const invokeSkill = vi.fn(async (_skill, value) => result(value));
    for (const value of [null, {}, { ...input(), brief: '' }, { ...input(), context: [] },
      { ...input(), artifact_path: '' }, { ...input(), tier: 'fast' }]) {
      await expect(runCapability('ux.copy', value, { invokeSkill })).rejects.toThrow();
    }
    await expect(runCapability('ux.copy', input(), {})).rejects.toThrow('invokeSkill');
    await expect(runCapability('unknown', input(), { invokeSkill })).rejects.toThrow('No UX implementation');
    expect(invokeSkill).not.toHaveBeenCalled();
    await expect(runCapability('ux.copy', input(), { invokeSkill: async () => {
      throw new ImplementationUnavailableError('Default cannot be loaded');
    } })).rejects.toThrow('All UX implementations unavailable');
  });

  it('dispatches the quick design/build sequence without any optional plugins', async () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-ux-quick-'));
    try {
      const sequence = [
        ['ux.design-system', '03-direction.md'], ['ux.visual-direction', '03-direction.md'],
        ['ux.edge-states', '04-screens.md'], ['ux.copy', '04-screens.md'],
        ['ux.a11y-design', '04-screens.md'], ['ux.build', '05-build.md'],
        ['ux.critique', '06-verify.md'], ['ux.handoff', '07-handoff.md'],
      ];
      const invokeSkill = vi.fn(async (skill, value) => {
        const body = read(`skills/${skill}/SKILL.md`);
        expect(body).toContain('platforms: [all]');
        fs.appendFileSync(value.artifact_path, `\nSynthetic ${skill} dispatch\n`);
        return result(value);
      });
      for (const [id, filename] of sequence) {
        const value = input('quick', path.join(temporary, filename));
        const report = await runCapability(id, value, { callableSkills: [], invokeSkill });
        expect(report.implementation.provider).toBe('aiwg');
        expect(fs.readFileSync(value.artifact_path, 'utf8')).toContain(report.implementation.skill);
      }
      expect(invokeSkill).toHaveBeenCalledTimes(sequence.length);
      // This fixture demonstrates dispatch only; live checks and human gates remain required.
      expect(resolveImplementation('ux.a11y-live')).toBeNull();
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  });
});
