import { describe, expect, it } from 'vitest';
import {
  collectModelOverrideDeployArgs,
  collectUseModelDeployArgs,
  collectUseScopeDeployArgs,
  resolveUseWrapperModelExpectations,
} from '../../../../src/cli/handlers/use.js';

describe('use model option parity', () => {
  it('collects model, tier, filter, and both persistence options for deployment', () => {
    expect(collectUseModelDeployArgs([
      '--target', '/tmp/project',
      '--model-tier', 'economy',
      '--filter', 'review-*',
      '--filter-role', 'coding',
      '--reasoning-model', 'provider/reasoning',
      '--save',
      '--save-user',
      '--verbose',
    ])).toEqual([
      '--model-tier', 'economy',
      '--filter', 'review-*',
      '--filter-role', 'coding',
      '--reasoning-model', 'provider/reasoning',
      '--save',
      '--save-user',
    ]);
  });

  it('keeps filter selectors out of exact model override calculation', () => {
    expect(collectModelOverrideDeployArgs([
      '--filter', 'review-*',
      '--filter-role', 'coding',
      '--coding-model', 'provider/coding',
    ])).toEqual(['--coding-model', 'provider/coding']);
  });

  it('derives exact wrapper expectations with deployment precedence and aliases', () => {
    const result = resolveUseWrapperModelExpectations({
      provider: 'codex',
      modelDeployArgs: [
        '--model', 'all-model',
        '--model-tier', 'economy',
        '--reasoning-model', 'premium-alias',
      ],
      catalogModels: {
        reasoning: 'catalog-reasoning',
        coding: 'catalog-coding',
        efficiency: 'catalog-efficiency',
      },
      modelsConfig: { shorthand: { 'premium-alias': 'resolved-premium' } },
    });
    expect(result).toEqual({
      reasoning: 'resolved-premium',
      coding: 'catalog-efficiency',
      efficiency: 'catalog-efficiency',
    });
  });
});

describe('use scope deploy arguments', () => {
  it.each([['--scope', 'user'], ['--user']])('normalizes user scope %j', (...args) => {
    expect(collectUseScopeDeployArgs(args)).toEqual(['--scope', 'user']);
  });

  it('keeps project deploys at project scope', () => {
    expect(collectUseScopeDeployArgs([])).toEqual([]);
    expect(collectUseScopeDeployArgs(['--scope', 'project'])).toEqual(['--scope', 'project']);
  });
});
