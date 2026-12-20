// Guard lazy schema compilation across the CLI's shared import graph.
import { afterEach, describe, expect, it, vi } from 'vitest';

// Effect cases use a non-HITL schema: HITL validators are compiled at import.
const cases = [
  ['effect validation', async () => {
    const schema = await import('../../../src/effects/schema.js');
    return () => expect(schema.isEffectSchemaValid('roleBundle', {})).toBe(false);
  }],
  ['effect diagnostics', async () => {
    const schema = await import('../../../src/effects/schema.js');
    return () => expect(schema.effectSchemaErrors('roleBundle', {})).toContain('/ required');
  }],
  ['effect assertion', async () => {
    const schema = await import('../../../src/effects/schema.js');
    return () => expect(() => schema.assertEffectSchema('roleBundle', {}))
      .toThrow('Effect ledger roleBundle document does not conform to its versioned schema');
  }],
  ['D17 artifact', async () => {
    const artifacts = await import('../../../src/decision/ensemble-study/artifacts.js');
    return () => expect(() => artifacts.validateD17Artifact('analysis', {})).toThrow('D17 invalid analysis artifact');
  }],
  ['D17 protocol', async () => {
    const protocol = await import('../../../src/decision/ensemble-study/protocol.js');
    return () => expect(() => protocol.validateD17Analysis(protocol.D17_ANALYSIS)).not.toThrow();
  }],
  ['decision graph', async () => {
    const graph = await import('../../../src/decision/graph.js');
    return () => expect(() => graph.planDecisionGraph({}, new Set())).toThrow('invalid decision graph schema');
  }],
  ['decision job', async () => {
    const job = await import('../../../src/decision/job-contract.js');
    return () => expect(() => job.validateDecisionJob({})).toThrow('invalid decision job schema');
  }],
  ['dataset contract', async () => {
    const dataset = await import('../../../src/dataset/contracts.js');
    return () => expect(dataset.validateDatasetContract({}).valid).toBe(false);
  }],
  ['dataset binding selection', async () => {
    const binding = await import('../../../src/dataset/service-binding-contract.js');
    return () => expect(() => binding.requireDatasetBindingSelection({})).toThrow('DATASET_BINDING_SELECTION_INVALID');
  }],
  ['dataset service binding', async () => {
    const binding = await import('../../../src/dataset/service-binding-contract.js');
    return () => expect(() => binding.requireDatasetServiceBinding({})).toThrow('DATASET_BINDING_CONTRACT_INVALID');
  }],
  ['worker adapter', async () => {
    const policy = await import('../../../src/models/provider-policy.js');
    return () => expect(policy.WorkerAdapterSchema.safeParse({}).success).toBe(false);
  }],
  ['models handler', async () => {
    await import('../../../src/cli/handlers/models.js');
    const policy = await import('../../../src/models/provider-policy.js');
    return () => expect(policy.WorkerAdapterSchema.safeParse({}).success).toBe(false);
  }],
  ['tagged rule frontmatter', async () => {
    const rules = await import('../../../src/rules/activation.mjs');
    return () => expect(rules.validateRuleFrontmatter({ activation: 'unknown' }).valid).toBe(false);
  }],
  ['legacy rule frontmatter', async () => {
    const rules = await import('../../../src/rules/activation.mjs');
    return () => expect(rules.validateRuleFrontmatter({}).valid).toBe(true);
  }],
] as const;

describe('schema validators initialize only on first use', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(cases)('%s imports without compiling and reuses its first validator', async (_name, load) => {
    vi.resetModules();
    // HITL validation compiles at import by design (see the HITL block below) and
    // several modules import it transitively; load it first so each case counts
    // only its own validators.
    await import('../../../src/policy/hitl-validation.js');
    // Both draft implementations share Core. Count its internal compiler too:
    // Ajv.getSchema can compile a registered schema without calling compile().
    const { default: AjvCore } = await import('ajv/dist/core.js');
    const compile = vi.spyOn(AjvCore.prototype, 'compile');
    const internalCompile = vi.spyOn(AjvCore.prototype as unknown as {
      _compileSchemaEnv: (...args: unknown[]) => unknown;
    }, '_compileSchemaEnv');
    const validate = await load();
    expect(compile).not.toHaveBeenCalled();
    expect(internalCompile).not.toHaveBeenCalled();

    validate();
    expect(internalCompile.mock.calls.length).toBeGreaterThan(0);
    const firstCompiles = compile.mock.calls.length;
    const firstInternalCompiles = internalCompile.mock.calls.length;
    validate();
    expect(compile).toHaveBeenCalledTimes(firstCompiles);
    expect(internalCompile).toHaveBeenCalledTimes(firstInternalCompiles);
  });
});

describe('HITL validation compiles at import so resolution performs no file I/O', () => {
  afterEach(() => vi.restoreAllMocks());

  it('compiles its HITL validators while importing and none while validating', async () => {
    vi.resetModules();
    const { default: AjvCore } = await import('ajv/dist/core.js');
    const internalCompile = vi.spyOn(AjvCore.prototype as unknown as {
      _compileSchemaEnv: (...args: unknown[]) => unknown;
    }, '_compileSchemaEnv');
    const hitl = await import('../../../src/policy/hitl-validation.js');
    const atImport = internalCompile.mock.calls.length;
    expect(atImport).toBeGreaterThan(0);
    expect(hitl.validateHitlPolicy({})).toEqual([
      'authorization.hitl: invalid bounded policy (scope, categories, expiry or unknown fields)',
    ]);
    expect(hitl.validHitlAction({})).toBe(false);
    expect(hitl.validHitlReceipt({})).toBe(false);
    expect(() => hitl.readHitlReceipt({})).toThrow('Invalid HITL receipt');
    expect(internalCompile).toHaveBeenCalledTimes(atImport);
  });
});
