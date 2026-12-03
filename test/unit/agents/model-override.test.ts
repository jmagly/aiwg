/**
 * Model Override Tests
 *
 * Tests for CLI model override functionality:
 * - --model blanket override
 * - --reasoning-model / --coding-model / --efficiency-model individual overrides
 * - Shorthand resolution (opus, sonnet, haiku)
 * - modelsConfig loading and wiring
 * - Precedence: CLI > models.json > defaults
 *
 * @issue #411
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FACTORY_DEPLOY_MODELS,
  DEFAULT_SHORTHAND,
  LEGACY_MODELS,
  buildFactoryModelsConfig,
} from '../../fixtures/models.js';

// Import the functions we need to test
// We test the provider mapModel functions directly since deploy-agents.mjs
// is a script entry point (harder to unit test)
import { mapModel as claudeMapModel, transformAgent as claudeTransformAgent, pinBareModelAlias } from '../../../tools/agents/providers/claude.mjs';
import { mapModel as factoryMapModel } from '../../../tools/agents/providers/factory.mjs';
import { deployModelOverrides } from './model-override-deployment.js';
import { loadModelConfig } from '../../../tools/agents/providers/base.mjs';

describe('Model Override - Claude Provider', () => {
  describe('mapModel with CLI overrides', () => {
    it('should use reasoningModel for opus agents', () => {
      const result = claudeMapModel('opus', { reasoningModel: 'my-custom-opus' }, {});
      expect(result).toBe('my-custom-opus');
    });

    it('should use codingModel for sonnet agents', () => {
      const result = claudeMapModel('sonnet', { codingModel: 'my-custom-sonnet' }, {});
      expect(result).toBe('my-custom-sonnet');
    });

    it('should use efficiencyModel for haiku agents', () => {
      const result = claudeMapModel('haiku', { efficiencyModel: 'my-custom-haiku' }, {});
      expect(result).toBe('my-custom-haiku');
    });

    it('should default to opus for reasoning when only codingModel is set', () => {
      const result = claudeMapModel('opus', { codingModel: 'my-sonnet' }, {});
      expect(result).toBe('opus');
    });

    it('should default to haiku for efficiency when only codingModel is set', () => {
      const result = claudeMapModel('haiku', { codingModel: 'my-sonnet' }, {});
      expect(result).toBe('haiku');
    });

    it('should handle blanket override (all three set to same value)', () => {
      const modelCfg = {
        reasoningModel: 'sonnet',
        codingModel: 'sonnet',
        efficiencyModel: 'sonnet',
      };
      expect(claudeMapModel('opus', modelCfg, {})).toBe('sonnet');
      expect(claudeMapModel('sonnet', modelCfg, {})).toBe('sonnet');
      expect(claudeMapModel('haiku', modelCfg, {})).toBe('sonnet');
    });
  });

  describe('mapModel without overrides', () => {
    it('should pass through shorthand unchanged for Claude', () => {
      expect(claudeMapModel('opus', {}, {})).toBe('opus');
      expect(claudeMapModel('sonnet', {}, {})).toBe('sonnet');
      expect(claudeMapModel('haiku', {}, {})).toBe('haiku');
    });

    it('should default to sonnet when model is null', () => {
      expect(claudeMapModel(null, {}, {})).toBe('sonnet');
    });
  });
});

describe('Model Override - Factory Provider', () => {
  const defaultModelsConfig = buildFactoryModelsConfig();

  describe('mapModel with CLI overrides', () => {
    it('should use reasoningModel for opus agents', () => {
      const result = factoryMapModel('opus', { reasoningModel: LEGACY_MODELS.gpt53codex }, defaultModelsConfig);
      expect(result).toBe(LEGACY_MODELS.gpt53codex);
    });

    it('should use codingModel for sonnet agents', () => {
      const result = factoryMapModel('sonnet', { codingModel: LEGACY_MODELS.gpt53codex }, defaultModelsConfig);
      expect(result).toBe(LEGACY_MODELS.gpt53codex);
    });

    it('should use efficiencyModel for haiku agents', () => {
      const result = factoryMapModel('haiku', { efficiencyModel: LEGACY_MODELS.gpt5codexMini }, defaultModelsConfig);
      expect(result).toBe(LEGACY_MODELS.gpt5codexMini);
    });

    it('should handle blanket override (all three set to same value)', () => {
      const modelCfg = {
        reasoningModel: FACTORY_DEPLOY_MODELS.coding,
        codingModel: FACTORY_DEPLOY_MODELS.coding,
        efficiencyModel: FACTORY_DEPLOY_MODELS.coding,
      };
      expect(factoryMapModel('opus', modelCfg, defaultModelsConfig)).toBe(FACTORY_DEPLOY_MODELS.coding);
      expect(factoryMapModel('sonnet', modelCfg, defaultModelsConfig)).toBe(FACTORY_DEPLOY_MODELS.coding);
      expect(factoryMapModel('haiku', modelCfg, defaultModelsConfig)).toBe(FACTORY_DEPLOY_MODELS.coding);
    });
  });

  describe('mapModel with modelsConfig (no CLI overrides)', () => {
    it('should resolve opus via shorthand to factory model', () => {
      const result = factoryMapModel('opus', {}, defaultModelsConfig);
      expect(result).toBe(FACTORY_DEPLOY_MODELS.reasoning);
    });

    it('should resolve sonnet via shorthand to factory model', () => {
      const result = factoryMapModel('sonnet', {}, defaultModelsConfig);
      expect(result).toBe(FACTORY_DEPLOY_MODELS.coding);
    });

    it('should resolve haiku via shorthand to factory model', () => {
      const result = factoryMapModel('haiku', {}, defaultModelsConfig);
      expect(result).toBe(FACTORY_DEPLOY_MODELS.efficiency);
    });

    it('should use factory_shorthand when available', () => {
      const config = {
        ...defaultModelsConfig,
        factory_shorthand: {
          opus: 'custom-opus',
          sonnet: 'custom-sonnet',
          haiku: 'custom-haiku',
        },
      };
      expect(factoryMapModel('opus', {}, config)).toBe('custom-opus');
      expect(factoryMapModel('sonnet', {}, config)).toBe('custom-sonnet');
    });

    it('should default to coding model when model is null', () => {
      const result = factoryMapModel(null, {}, defaultModelsConfig);
      expect(result).toBe(FACTORY_DEPLOY_MODELS.coding);
    });
  });

  describe('mapModel with empty config', () => {
    it('should fall back to DEFAULT_FACTORY_MODELS', () => {
      const result = factoryMapModel('opus', {}, {});
      expect(result).toBe(FACTORY_DEPLOY_MODELS.reasoning);
    });
  });
});

describe('loadModelConfig', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'aiwg-model-defaults-'));
    vi.stubEnv('HOME', directory);
    vi.stubEnv('USERPROFILE', directory);
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  it('should return an object with shorthand mappings', () => {
    // Load shipped defaults, independent of project and user configuration.
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const config = loadModelConfig(repoRoot);
    expect(config).toBeDefined();
    expect(config.shorthand).toBeDefined();
    expect(config.shorthand.opus).toBeDefined();
    expect(config.shorthand.sonnet).toBeDefined();
    expect(config.shorthand.haiku).toBeDefined();
  });

  it('should include provider configs', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const config = loadModelConfig(repoRoot);
    expect(config.factory).toBeDefined();
    expect(config.factory.reasoning).toBeDefined();
    expect(config.factory.coding).toBeDefined();
    expect(config.factory.efficiency).toBeDefined();
  });

  it('pins Claude Code tiers to standard-context variants by default, keeping 1M an explicit opt-in (#2563)', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const config = loadModelConfig(repoRoot);
    // A bare alias inherits a 1M-context parent and subagent dispatch then
    // hits the usage-credit gate (#1442); the defaults are pinned variants.
    expect(config.claude.reasoning.model).toBe('claude-opus-5-5');
    expect(config.claude.coding.model).toBe('claude-sonnet-5-5');
    expect(config.claude.efficiency.model).toBe('claude-haiku-5-5');
    expect(config.claude_shorthand.sonnet).toBe('sonnet');
    expect(config.claude_shorthand['sonnet-1m']).toBe('sonnet[1m]');
    expect(config.shorthand.sonnet).toBe('claude-sonnet-5-5');
    // Flagship is resolvable only by explicit election, never as a role default.
    expect(config.shorthand.fable).toBe('claude-fable-5-1');
    expect(Object.values(config.claude).map((role: { model: string }) => role.model))
      .not.toContain('claude-fable-5-1');
  });

  it('should tag config with _source', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const config = loadModelConfig(repoRoot);
    expect(config._source).toBeDefined();
    expect(typeof config._source).toBe('string');
  });
});

describe('Blanket --model flag behavior', () => {
  // Exercise argument parsing, option precedence and provider output together.

  it('blanket should set all tiers when none individually specified', async () => {
    const cfg = deployModelOverrides(['--model', 'sonnet']);
    expect(cfg.reasoningModel).toBe('sonnet');
    expect(cfg.codingModel).toBe('sonnet');
    expect(cfg.efficiencyModel).toBe('sonnet');
  });

  it('individual tier should override blanket', async () => {
    const cfg = deployModelOverrides(['--model', 'sonnet', '--reasoning-model', 'opus']);
    expect(cfg.reasoningModel).toBe('opus');
    expect(cfg.codingModel).toBe('sonnet');
    expect(cfg.efficiencyModel).toBe('sonnet');
  });

  it('all individual tiers should override blanket', async () => {
    const cfg = deployModelOverrides(['--model', 'sonnet', '--reasoning-model', 'opus', '--coding-model', 'haiku', '--efficiency-model', 'inherit']);
    expect(cfg.reasoningModel).toBe('opus');
    expect(cfg.codingModel).toBe('haiku');
    expect(cfg.efficiencyModel).toBe('inherit');
  });
});

describe('Claude default alias compilation (#2563)', () => {
  const modelsConfig = {
    claude: {
      reasoning: { model: 'claude-opus-4-7' },
      coding: { model: 'claude-sonnet-4-6' },
      efficiency: { model: 'claude-haiku-4-5' },
    },
  };
  const agent = (model: string) => `---\nname: x\ndescription: y\nmodel: ${model}\ntools: Read\n---\n\n# X\n`;

  it('pins bare aliases from the models.json claude tiers when no override is given', () => {
    expect(claudeTransformAgent('x.md', agent('sonnet'), { modelsConfig })).toContain('model: claude-sonnet-4-6');
    expect(claudeTransformAgent('x.md', agent('opus'), { modelsConfig })).toContain('model: claude-opus-4-7');
    expect(claudeTransformAgent('x.md', agent('haiku'), { modelsConfig })).toContain('model: claude-haiku-4-5');
    expect(claudeTransformAgent('x.md', agent('Sonnet'), { modelsConfig })).toContain('model: claude-sonnet-4-6');
  });

  it('leaves pinned ids, inherit, 1M opt-ins, and placeholders untouched', () => {
    for (const value of ['claude-sonnet-4-6', 'inherit', 'sonnet[1m]', 'opus-1m', '<recommended-model>', 'claude-opus-4-7[1m]']) {
      expect(claudeTransformAgent('x.md', agent(value), { modelsConfig })).toBe(agent(value));
    }
    expect(claudeTransformAgent('x.md', '# no frontmatter\nmodel: sonnet\n', { modelsConfig })).toBe('# no frontmatter\nmodel: sonnet\n');
  });

  it('does nothing without a claude tier block and honors explicit overrides first', () => {
    expect(claudeTransformAgent('x.md', agent('sonnet'), {})).toBe(agent('sonnet'));
    expect(claudeTransformAgent('x.md', agent('sonnet'), { modelsConfig, codingModel: 'my-sonnet' })).toContain('model: my-sonnet');
    expect(pinBareModelAlias(agent('sonnet'), { coding: 'sonnet' })).toBe(agent('sonnet'));
  });
});
