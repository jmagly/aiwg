// Strict compilation and versioned opt-in fields stay on the registered playbook schema.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateContractedPlaybook, flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
import { playbookSchema, strictAjv, validateStepField } from '../../../src/flow/step-validation.js';
const fixture = () => JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8'));

describe('typed step schema revision 1', () => {
  it('uses the existing registered schema and compiles strictly', () => {
    expect(() => strictAjv().compile(playbookSchema())).not.toThrow();
    const registry = readFileSync('schemas/catalog/domains/repository-json-schemas.json', 'utf8');
    expect(registry).toContain(playbookSchema().$id);
    expect(() => validateContractedPlaybook(fixture())).not.toThrow();
  });
  it.each(['version', 'contract-version', 'no-opt-in', 'terminal-edges', 'no-edges', 'extra', 'bad-pointer'])('rejects %s', kind => {
    const p = fixture();
    if (kind === 'version') p.spec.routing.version = 2;
    if (kind === 'contract-version') p.spec.steps[0].contract.version = 2;
    if (kind === 'no-opt-in') delete p.spec.routing;
    if (kind === 'terminal-edges') p.spec.steps[0].terminal_outcome = 'success';
    if (kind === 'no-edges') p.spec.steps[0].allowed_successors = [];
    if (kind === 'extra') p.spec.routing.dynamic = true;
    if (kind === 'bad-pointer') p.spec.steps[0].allowed_successors[0].when.output = '/bad~2pointer';
    expect(() => validateContractedPlaybook(p)).toThrow('FLOW_CONTRACT_INVALID');
  });
  it('validates the runtime report against the same schema owner', () => {
    const ledger = JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow-ledger.json', 'utf8'));
    expect(() => validateStepField('stepRoutingReportV1', ledger.flowRouting)).not.toThrow();
    const p = fixture(); p.status = { stepRouting: ledger.flowRouting };
    expect(() => validateContractedPlaybook(p)).not.toThrow();
  });
  it('keeps projection opt-in and preserves the caller bytes', () => {
    const p = fixture(), bytes = JSON.stringify(p);
    const projected = flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
    expect(projected.cycles[1].inputBindings).toEqual(p.spec.steps[1].inputs);
    expect(JSON.stringify(p)).toBe(bytes);
    delete p.spec.routing;
    for (const step of p.spec.steps) { delete step.contract; delete step.allowed_successors; delete step.terminal_outcome; }
    expect(() => flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }))).toThrow('FLOW_CONTRACT_REQUIRED');
  });
});
