/** Profile assessment, audit disposition and operator-approved constraint proposals (#4529). */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Ajv from 'ajv';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConstraintRegistry, validateConstraints } from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import {
  adoptProposal, commitProfileAdoption, proposeConstraint, recordedApproval,
} from '../../../agentic/code/frameworks/cicd-complete/validators/constraint-proposals.mjs';
import {
  assessConstraintProfile, auditFindings, expressibility, providerExpressibility, redMainRecoverySuggestions,
  renderAssessmentReport,
} from '../../../agentic/code/frameworks/cicd-complete/validators/profile-assessment.mjs';

const root = path.resolve(__dirname, '../../..');
const framework = path.join(root, 'agentic/code/frameworks/cicd-complete');
const registry = loadConstraintRegistry();
const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));
const textFile = (file: string) => ({ path: file, text: read(file) });
const profileIds = () => registry.profiles.get('aiwg:cicd-complete/enterprise-cost').spec.constraints.map((entry: { id: string }) => entry.id);
const capacityDir = path.join(root, 'test/fixtures/cicd/constraints/capacity');
const shapeDir = path.join(root, 'test/fixtures/cicd/pipeline-shape');
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function capacityInputs(provider = 'github-actions') {
  const pipeline = json(path.join(capacityDir, 'pipeline.json'));
  const environment = json(path.join(capacityDir, 'environment.json'));
  const workflow = provider === 'gitea-actions' ? 'gitea-workflow.yml' : 'github-workflow.yml';
  return assessConstraintProfile(pipeline, [environment], registry, {
    provider, evidenceFiles: [textFile(path.join(capacityDir, workflow)), textFile(path.join(capacityDir, 'environment.json'))],
  });
}
const byId = (assessment: { constraints: Array<{ id: string }> }, id: string) =>
  assessment.constraints.find(item => item.id === id);
const approvalFor = (proposal: ReturnType<typeof proposeConstraint>, profile: string) => ({
  tool: 'question', questionId: `adopt-${proposal.definition.metadata.name}`, decision: 'approve',
  answer: 'Adopt this constraint into the operator profile', constraintId: proposal.definition.metadata.name, profile,
});

describe('ci-assess and ci-pipeline-audit on enterprise-cost fixtures', () => {
  it('reports every enterprise-cost constraint on the capacity and pipeline-shape repositories', () => {
    const capacity = capacityInputs();
    const shape = assessConstraintProfile(json(path.join(shapeDir, 'pipeline.json')), [json(path.join(shapeDir, 'environment.json'))], registry, {
      provider: 'github-actions', workflows: [load(read(path.join(shapeDir, 'github-actions.yml')))],
      shapeBindings: json(path.join(shapeDir, 'bindings.json')),
      evidenceFiles: [textFile(path.join(shapeDir, 'github-actions.yml')), textFile(path.join(shapeDir, 'environment.json'))],
    });
    for (const assessment of [capacity, shape]) {
      expect(assessment.profiles).toEqual(['aiwg:cicd-complete/enterprise-cost']);
      expect(assessment.constraints.map(item => item.id)).toEqual(profileIds());
      for (const status of assessment.constraints.map(item => item.status)) {
        expect(['met', 'violated', 'not-expressible', 'off']).toContain(status);
      }
    }
    expect(byId(capacity, 'capacity.job-timeouts-are-ceilings')).toMatchObject({ enforcement: 'blocking', status: 'met' });
    expect(byId(capacity, 'capacity.job-timeouts-are-ceilings').evidence[0]).toMatchObject({
      file: expect.stringContaining('github-workflow.yml'), line: expect.any(Number),
    });
    expect(read(byId(capacity, 'capacity.job-timeouts-are-ceilings').evidence[0].file)
      .split('\n')[byId(capacity, 'capacity.job-timeouts-are-ceilings').evidence[0].line - 1]).toContain('timeout-minutes');
    expect(byId(shape, 'pr.verdict-budget').status).toBe('met');
    expect(byId(shape, 'recovery.main-green-gate')).toMatchObject({ enforcement: 'blocking', status: 'violated' });
  });

  it('cites the violated job line and separates findings from recommendations', () => {
    const pipeline = json(path.join(capacityDir, 'pipeline.json'));
    delete pipeline.spec.stages[0].jobs[0].timeout_minutes;
    const assessment = assessConstraintProfile(pipeline, [json(path.join(capacityDir, 'environment.json'))], registry, {
      provider: 'github-actions', evidenceFiles: [textFile(path.join(capacityDir, 'github-workflow.yml'))],
    });
    const timeout = byId(assessment, 'capacity.job-timeouts-are-ceilings');
    expect(timeout).toMatchObject({ status: 'violated', enforcement: 'blocking' });
    expect(timeout.evidence).toEqual([{ file: expect.stringContaining('github-workflow.yml'), line: 7 }]);
    expect(read(path.join(capacityDir, 'github-workflow.yml')).split('\n')[6]).toContain('test:');
    const audit = auditFindings(assessment);
    expect(audit.findings).toContainEqual(expect.objectContaining({
      id: 'capacity.job-timeouts-are-ceilings', fix: expect.stringContaining('capacity.job-timeouts-are-ceilings'),
    }));
    expect(audit.recommendations.every(item => item.enforcement === 'advisory' && item.fix.includes(item.id))).toBe(true);
    expect(audit.findings.every(item => item.enforcement === 'blocking')).toBe(true);
    expect(audit.notExpressible.map(item => item.id)).toEqual(['capacity.spot-first', 'capacity.pack-for-consolidation']);
  });

  it('marks provider limits as not expressible and matches the capacity limitations fixture', () => {
    const limits = json(path.join(capacityDir, 'render-limitations.json'));
    expect(providerExpressibility['github-actions']).toEqual(limits['github-actions']);
    expect(providerExpressibility['gitea-actions']).toEqual(limits['gitea-actions']);
    expect(providerExpressibility['gitlab-ci']).toEqual(limits['gitlab-ci']);
    const github = capacityInputs();
    const gitea = capacityInputs('gitea-actions');
    expect(byId(github, 'capacity.scale-to-zero').status).toBe('met');
    expect(byId(github, 'capacity.spot-first').status).toBe('not-expressible');
    expect(expressibility('capacity.pool-caps', 'gitea-actions')?.field).toBe('scaling');
    expect(['capacity.scale-to-zero', 'capacity.pool-caps', 'capacity.spot-first', 'capacity.pack-for-consolidation']
      .every(id => byId(gitea, id).status === 'not-expressible')).toBe(true);
    const gitlab = assessConstraintProfile(json(path.join(capacityDir, 'pipeline.json')), [json(path.join(capacityDir, 'environment.json'))], registry, {
      provider: 'gitlab-ci',
    });
    expect(gitlab.constraints.every(item => item.status === 'not-expressible')).toBe(true);
    expect(auditFindings(gitlab).findings).toEqual([]);
  });

  it('fills the assessment report template with measured history and leaves missing history unavailable', () => {
    const template = read(path.join(framework, 'templates/ci-assessment-report-template.md'));
    const bare = renderAssessmentReport(capacityInputs());
    for (const heading of ['# CI assessment report', '## Opt-in profile compliance (#4529)', '## Audit disposition (#4529)', '## Reliability, duration and cost baseline']) {
      expect(template).toContain(heading);
      expect(bare).toContain(heading);
    }
    expect(bare).toContain('unavailable');
    expect(bare).not.toContain('runner-minutes per pull request | 0 |');
    const history = {
      runnerMinutesPerPullRequest: 12, runnerMinutesPerMainBatch: 40, onDemandShare: 0.25,
      idleRunnerSeconds: 30, queueWaitSeconds: 5, runHistory: json(path.join(root, 'test/fixtures/cicd/recovery/history.json')),
      shippedMigrations: [], proposedMigrations: [],
    };
    const assessed = assessConstraintProfile(json(path.join(capacityDir, 'pipeline.json')), [json(path.join(capacityDir, 'environment.json'))], registry, {
      provider: 'github-actions', history,
    });
    const report = renderAssessmentReport(assessed);
    expect(report).toContain('runner-minutes per pull request | 12 | measured');
    expect(report).toContain('runner-minutes per main batch | 40 | measured');
    expect(report).toContain('share of on-demand capacity | 0.25 | measured');
    expect(report).toContain('idle-runner time | 30 | measured');
    expect(report).toContain('queue wait | 5 | measured');
    expect(assessed.cost.backpressure.status).toBe('available');
    expect(report).toContain('lambda=');
    expect(byId(assessed, 'recovery.backpressure-bound').status).toBe('met');
  });
});

describe('ci-doctor recovery suggestions', () => {
  it('suggests the fixes-main label and a fix-forward change without writing a profile', () => {
    const shipped = path.join(framework, 'profiles/enterprise-cost.json');
    const before = createHash('sha256').update(read(shipped)).digest('hex');
    const environment = json(path.join(root, 'test/fixtures/cicd/valid/ci-environment.json'));
    environment.spec.constraints = [{ profile: 'aiwg:cicd-complete/enterprise-cost' }];
    const suggestions = redMainRecoverySuggestions(assessConstraintProfile(
      json(path.join(root, 'test/fixtures/cicd/recovery/pipeline.json')), [environment], registry));
    expect(suggestions).toEqual([
      { id: 'recovery.main-green-gate', action: expect.stringContaining('fixes-main') },
      { id: 'recovery.fix-forward', action: expect.stringContaining('fix-forward') },
    ]);
    expect(createHash('sha256').update(read(shipped)).digest('hex')).toBe(before);
  });
});

describe('ci-architect proposals and adoption', () => {
  it('validates a concurrency-group proposal against the constraint-definition schema', () => {
    const proposal = proposeConstraint('concurrency-group-hygiene');
    const validate = new Ajv({ strict: true, allErrors: true }).compile(json(path.join(framework, 'schemas/constraint-definition.schema.json')));
    expect(validate(proposal.definition), JSON.stringify(validate.errors)).toBe(true);
    expect(proposal).toMatchObject({
      pattern: 'concurrency-group hygiene', source: expect.stringContaining('concurrency'),
      rationale: expect.any(String), tradeoff: expect.any(String), params: { type: 'object' }, check: { validator: 'json-schema' },
    });
    expect(new Ajv({ strict: true }).compile(proposal.params)(proposal.defaults)).toBe(true);
    expect(new Ajv({ strict: true }).compile(proposal.check.assertion)).toBeTypeOf('function');
  });

  it('does not write a shipped profile without a recorded operator approval', () => {
    const shipped = path.join(framework, 'profiles/enterprise-cost.json');
    const before = read(shipped);
    const profile = json(shipped);
    const proposal = proposeConstraint('cache-keys');
    const destination = path.join(framework, 'profiles');
    expect(() => commitProfileAdoption({ destinationDir: destination, profile, proposal, approval: null, shippedRoot: framework })).toThrow(/operator approval required/);
    expect(() => commitProfileAdoption({
      destinationDir: destination, profile, proposal, approval: { confirmed: true, decision: 'approve' }, shippedRoot: framework,
    })).toThrow(/operator approval required/);
    expect(read(shipped)).toBe(before);
    expect(recordedApproval(approvalFor(proposal, profile.metadata.name), proposal, 'other-profile')).toBe(false);
    const adopted = profile;
    expect(() => adoptProposal(adopted, proposal, null)).toThrow(/operator approval required/);
    expect(adopted).toEqual(profile);
  });

  it('adopts into an operator profile only after approval and leaves the shipped profile unchanged', () => {
    const shipped = path.join(framework, 'profiles/enterprise-cost.json');
    const before = read(shipped);
    const proposal = proposeConstraint('concurrency-group-hygiene');
    const profile = {
      apiVersion: 'constraints.cicd.aiwg.io/v1alpha1', kind: 'ConstraintProfile',
      metadata: { name: 'example:operator-cost' }, spec: { constraints: [] as unknown[] },
    };
    const approval = approvalFor(proposal, profile.metadata.name);
    const directory = mkdtempSync(path.join(tmpdir(), 'ci-proposal-'));
    temporary.push(directory);
    expect(() => commitProfileAdoption({
      destinationDir: path.join(framework, 'profiles'), profile, proposal, approval, shippedRoot: framework,
    })).toThrow(/read-only/);
    expect(read(shipped)).toBe(before);
    const adopted = commitProfileAdoption({ destinationDir: directory, profile, proposal, approval, shippedRoot: framework, enforcement: 'blocking' });
    expect(read(shipped)).toBe(before);
    expect(adopted.spec.constraints).toEqual([{
      id: 'hygiene.concurrency-groups', enforcement: 'blocking', params: { cancel_on_pull_request: true }, rationale: proposal.rationale,
    }]);
    writeFileSync(path.join(directory, 'ADDON.yaml'), [
      'apiVersion: workflow.aiwg.io/v1', 'kind: WorkflowExtension', 'metadata:', '  name: example-operator-cost',
      'spec:', '  extends: cicd-complete', '  version: 1.0.0', '  description: Operator proposal fixture.',
      '  constraints: auto-discover', '  profiles: auto-discover', '',
    ].join('\n'));
    const active = loadConstraintRegistry({ extensionRoots: [directory] });
    expect(active.definitions.has('hygiene.concurrency-groups')).toBe(true);
    const pipeline = json(path.join(root, 'test/fixtures/cicd/valid/ci-pipeline-flag.json'));
    const environment = json(path.join(root, 'test/fixtures/cicd/valid/ci-environment.json'));
    environment.spec.constraints = [{ profile: 'example:operator-cost' }];
    expect(validateConstraints(pipeline, [environment], active).valid).toBe(false);
    for (const stage of pipeline.spec.stages) for (const job of stage.jobs) {
      job.inputs = { ...job.inputs, concurrency: { group: 'pull-request', cancel_in_progress: 'pull_request' } };
    }
    expect(validateConstraints(pipeline, [environment], active)).toEqual({ valid: true, diagnostics: [] });
    expect(read(path.join(framework, 'agents/ci-architect.md'))).toContain('native question tool');
    expect(read(path.join(framework, 'docs/agent-guide.md'))).toContain('## Adopt');
    expect(read(path.join(framework, 'docs/agent-guide.md'))).toContain('## Review');
    expect(read(path.join(framework, 'docs/agent-guide.md'))).toContain('## Propose');
  });
});
