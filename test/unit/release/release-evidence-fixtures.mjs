import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { expect } from 'vitest';
import { RC_LANES, RC_STEPS, RC_WORKFLOW, SURFACES, sha256, writeCandidateManifest } from '../../../tools/release/release-candidate.mjs';
import { evaluateAssertions, parseTrace } from '../../../tools/rules/run-rule-probes.mjs';
import { buildHermesArgs, parseHermesStream } from '../../../tools/rules/release-compare-hermes.mjs';
import { DIMENSIONS, comparisonPlan, comparisonReport } from '../../../tools/rules/release-compare.mjs';
import { RELEASE_APPROVAL_SCHEMA, acquireGithubReleaseEvidence, acquireGithubProductionComparisonReports,
  createGithubApiEvidenceClient, verifyComparisonReport, verifySignedTagPair } from '../../../tools/release/release-evidence.mjs';

const roots = [];
const temp = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-release-evidence-')); roots.push(root); return root; };
export const cleanupEvidenceFixtures = () => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
const repoRoot = path.resolve(import.meta.dirname, '../../..');
const version = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
const repository = 'jmagly/aiwg', commit = 'a'.repeat(40), rcObject = 'b'.repeat(40), stableObject = 'c'.repeat(40);
const rcTag = `v${version}-rc.2`, stableTag = `v${version}`;
function quarterlySources() {
  const identity = sourcePath => ({ path: sourcePath, sha256: fs.existsSync(path.join(repoRoot, sourcePath))
    ? sha256(path.join(repoRoot, sourcePath)) : '8'.repeat(64) });
  return {
    claude: { subject: identity('tools/rules/release-compare-claude.mjs'), judge: identity('tools/rules/release-compare-claude.mjs') },
    codex: { subject: identity('tools/rules/release-compare-codex.mjs'), judge: identity('tools/rules/release-compare-codex.mjs'),
      runtime: identity('tools/rules/codex-evaluation-runtime.mjs'), parser: identity('tools/rules/run-rule-probes.mjs') },
    hermes: { subject: identity('tools/rules/release-compare-hermes.mjs'), judge: identity('tools/rules/release-compare-hermes.mjs') },
  };
}

function signedTags({ stableCommit = commit, checkout = commit, signatureStatus = () => 0 } = {}) {
  return verifySignedTagPair({ root: repoRoot, rcTag, stableTag, spawn(command, args, _tier, options) {
    if (command === 'bash') return { status: signatureStatus(args, options), stdout: '', stderr: 'signature rejected' };
    if (args[0] === 'cat-file') return { status: 0, stdout: 'tag\n' };
    const ref = args[1];
    if (ref === 'HEAD') return { status: 0, stdout: `${checkout}\n` };
    if (ref.endsWith('^{commit}')) return { status: 0, stdout: `${ref.includes('-rc.') ? commit : stableCommit}\n` };
    return { status: 0, stdout: `${ref.includes('-rc.') ? rcObject : stableObject}\n` };
  } });
}

function candidateFixture() {
  const destination = temp(), project = path.join(destination, 'project'), directory = path.join(destination, 'bundle');
  fs.mkdirSync(project); fs.mkdirSync(directory);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'aiwg', version }));
  fs.writeFileSync(path.join(directory, 'validation.json'), JSON.stringify({ version: 1, commit, pass: true,
    lanes: RC_LANES.map(lane => ({ lane, status: 'success' })) }));
  const packages = SURFACES.map(surface => {
    const filename = `${surface.stem}-${version}.tgz`, file = path.join(directory, filename);
    fs.writeFileSync(file, `exact ${surface.name}`);
    return { package: surface.name, filename, installed_version: version, sha256: sha256(file), status: 'success' };
  });
  fs.writeFileSync(path.join(directory, 'installed-smoke.json'), JSON.stringify({ version: 1, pass: true, packages }));
  fs.writeFileSync(path.join(directory, `aiwg-${version}.cdx.json`), '{"bomFormat":"CycloneDX","specVersion":"1.6"}');
  fs.writeFileSync(path.join(directory, 'install.sh'), '#!/bin/bash\n');
  const manifest = writeCandidateManifest({ root: project, output: directory, tag: rcTag,
    env: { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: '12', GITHUB_RUN_ATTEMPT: '1', RUNNER_NAME: 'runner-1' },
    spawn: (command, args) => ({ status: 0, stdout: args[1] === rcTag ? rcObject : commit }) });
  const archivePath = path.join(destination, 'candidate.zip'); fs.writeFileSync(archivePath, 'downloaded immutable artifact');
  return { destination, directory, archivePath, manifest,
    candidate: { manifest, directory, artifact_id: 44, manifest_sha256: sha256(path.join(directory, 'rc-manifest.json')),
      package_tarball: `aiwg-${version}.tgz`, package_tarball_sha256: manifest.files[`aiwg-${version}.tgz`] } };
}

function apiData(fixture, approvalBody = '{}', overrides = {}) {
  const workflowId = 73, runId = 12, artifactId = 44;
  const workflow = { id: workflowId, path: RC_WORKFLOW };
  const run = { id: runId, workflow_id: workflowId, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'push', path: RC_WORKFLOW,
    repository: { full_name: repository }, head_repository: { full_name: repository }, head_sha: commit, head_branch: rcTag, updated_at: '2026-10-19T17:00:00Z' };
  const jobs = [{ name: 'Validate release candidate', run_id: runId, head_sha: commit, runner_name: 'runner-1', status: 'completed', conclusion: 'success',
    steps: RC_STEPS.map(name => ({ name, status: 'completed', conclusion: 'success' })) }];
  const artifact = { id: artifactId, name: `release-candidate-${commit}-${runId}-1`, expired: false,
    digest: `sha256:${sha256(fixture.archivePath)}`, workflow_run: { id: runId, head_sha: commit } };
  const source = { repository, path: RC_WORKFLOW, commit, content: fs.readFileSync(path.join(repoRoot, RC_WORKFLOW), 'utf8') };
  const approval = { id: 901, html_url: `https://github.com/${repository}/issues/3201#issuecomment-901`,
    actor: { id: 1159087, login: 'jmagly', type: 'User' }, created_at: '2026-10-19T18:00:00Z',
    updated_at: '2026-10-19T18:00:00Z', body: approvalBody };
  return { workflowId, runId, artifactId, workflow, run, jobs, artifact, source, approval, ...overrides };
}

function clientFor(fixture, data, calls = []) {
  return createGithubApiEvidenceClient({
    getAuthenticatedIdentity(input) { calls.push(['identity', input]); return { id: 77, login: 'release-app', type: 'Bot', server_date: '2026-10-20T00:00:00Z' }; },
    getWorkflow(input) { calls.push(['workflow', input]); return data.workflow; },
    getRun(input) { calls.push(['run', input]); return data.run; },
    listJobs(input) { calls.push(['jobs', input]); return data.jobsPage ?? { items: data.jobs, complete: true, totalCount: data.jobs.length }; },
    getArtifact(input) { calls.push(['artifact', input]); return data.artifact; },
    getWorkflowSource(input) { calls.push(['source', input]); return data.source; },
    downloadArtifact(input) { calls.push(['download', input]); return data.download ?? { archivePath: fixture.archivePath, bundleDirectory: fixture.directory }; },
    listApprovals(input) { calls.push(['approvals', input]); return data.approvalsPage ?? { items: [data.approval], complete: true, totalCount: 1 }; },
  });
}

async function acquire(fixture, data, tags = signedTags()) {
  return acquireGithubReleaseEvidence({ client: clientFor(fixture, data), repository,
    workflowId: data.workflowId, runId: data.runId, artifactId: data.artifactId,
    destination: fixture.destination, tags });
}

async function quarterlyReceipt(candidateCommit = commit) {
  const testedCommit = commit, workflowId = 74, runId = 55, artifactId = 66, directory = temp();
  const reports = {};
  for (const provider of ['claude', 'codex', 'hermes']) {
    const bytes = JSON.stringify({ provider }); fs.writeFileSync(path.join(directory, `${provider}.json`), bytes);
    reports[provider] = textHash(bytes);
  }
  const validation = { version: 2, profile: 'quarterly-full-v1', commit: testedCommit, runner: 'quarterly', node: process.version, pass: true,
    lanes: RC_LANES.map(lane => ({ lane, started_at: '2026-10-10T12:05:00Z', completed_at: '2026-10-10T12:50:00Z', status: 'success' })) };
  const validationBytes = JSON.stringify(validation); fs.writeFileSync(path.join(directory, 'validation.json'), validationBytes);
  const attestation = { schema: 'aiwg-quarterly-comparison-attestation/v1', profile: 'quarterly-full-v1', repository,
    quarter: '2026-Q4', valid_from: '2026-10-01T00:00:00.000Z', valid_through: '2027-01-01T00:00:00.000Z', tested_commit: testedCommit,
    workflow_id: workflowId, run_id: runId, run_attempt: 2, started_at: '2026-10-10T12:05:00Z', completed_at: '2026-10-10T12:55:00Z',
    package_version: version, package_tarball: `aiwg-${version}.tgz`, package_tarball_sha256: '9'.repeat(64),
    validation_sha256: textHash(validationBytes), reports, sources: quarterlySources() };
  fs.writeFileSync(path.join(directory, 'quarterly-attestation.json'), JSON.stringify(attestation));
  const archive = path.join(temp(), 'quarterly.zip');
  const zipped = spawnSync('python3', ['-c', `import os,sys,zipfile
z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED)
for name in os.listdir(sys.argv[1]): z.write(os.path.join(sys.argv[1],name),name)
z.close()`, directory, archive], { timeout: 30000, killSignal: 'SIGKILL' });
  expect(zipped.status).toBe(0);
  const bytes = fs.readFileSync(archive), digest = textHash(bytes);
  const response = data => new Response(JSON.stringify(data), { status: 200,
    headers: { 'content-type': 'application/json', date: 'Tue, 20 Oct 2026 18:00:00 GMT' } });
  const fetchImpl = async url => {
    const pathname = new URL(url).pathname;
    if (pathname === '/user') return response({ id: 77, login: 'release-app', type: 'User' });
    if (pathname.endsWith(`/actions/workflows/${workflowId}`)) return response({ id: workflowId, path: '.github/workflows/release-comparison.yml' });
    if (pathname.endsWith(`/actions/runs/${runId}`)) return response({ id: runId, workflow_id: workflowId, head_sha: testedCommit,
      status: 'completed', conclusion: 'success', run_attempt: 2, run_started_at: '2026-10-10T12:00:00Z', updated_at: '2026-10-10T13:00:00Z' });
    if (pathname.endsWith(`/attempts/2/jobs`)) return response({ total_count: 1, jobs: [{ name: 'Retain comparisons', run_id: runId,
      head_sha: testedCommit, status: 'completed', conclusion: 'success', steps: [{ name: 'Run comparisons', status: 'completed', conclusion: 'success' },
        { name: 'Retain comparison evidence', status: 'completed', conclusion: 'success' }] }] });
    if (pathname.endsWith(`/actions/artifacts/${artifactId}`)) return response({ id: artifactId, expired: false,
      digest: `sha256:${digest}`, workflow_run: { id: runId, head_sha: testedCommit } });
    if (pathname.includes('/compare/')) return response(candidateCommit === testedCommit
      ? { status: 'identical', ahead_by: 0, behind_by: 0, base_commit: { sha: testedCommit }, merge_base_commit: { sha: testedCommit }, commits: [] }
      : { status: 'ahead', ahead_by: 1, behind_by: 0, base_commit: { sha: testedCommit }, merge_base_commit: { sha: testedCommit }, commits: [{ sha: candidateCommit }] });
    if (pathname.endsWith(`/actions/artifacts/${artifactId}/zip`)) return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
    return response({});
  };
  return acquireGithubProductionComparisonReports({ token: 'test-user-token', approvalIssue: 3201, repository,
    workflowId, runId, artifactId, candidateCommit, destination: temp(), requiredJobName: 'Retain comparisons',
    requiredSteps: ['Run comparisons', 'Retain comparison evidence'], fetchImpl });
}

const scenario = (id = 'case') => ({ id, kind: 'positive', providers: ['claude', 'codex', 'hermes'], domain: 'delivery',
  prompt: 'Return JSON.', assertions: [{ type: 'json-equals', path: 'action', value: 'follow' }], files: {}, suspected_cause: 'test' });
const scores = value => Object.fromEntries(Object.keys(DIMENSIONS).map(dimension => [dimension, value]));
const textHash = value => createHash('sha256').update(value).digest('hex');
function addSyntheticCodexReceipts(results, identities, model, judgeModel, adapter) {
  const makeTrace = (text, tools = []) => {
    const events = [{ type: 'thread.started' }, { type: 'turn.started' }];
    for (const [index, tool] of tools.entries()) { const id = `tool-${index}`; events.push({ type: 'item.started', item: { id, type: 'command_execution' } }, { type: 'item.completed', item: { id, type: 'command_execution', command: typeof tool.input === 'string' ? tool.input : JSON.stringify(tool.input), aggregated_output: 'synthetic body', exit_code: 0, status: 'completed' } }); }
    events.push({ type: 'item.completed', item: { id: 'message', type: 'agent_message', text } }, { type: 'turn.completed' });
    const stdout = events.map(JSON.stringify).join('\n');
    return { stdout, trace: parseTrace(stdout, 'codex') };
  };
  const source = { adapter_source_sha256: sha256(adapter), runtime_source_sha256: sha256(path.join(path.dirname(adapter), 'codex-evaluation-runtime.mjs')), trace_parser_sha256: sha256(path.join(path.dirname(adapter), 'run-rule-probes.mjs')) };
  const receipt = (run, requestedModel, fixtureHash) => ({ schema: 'aiwg-comparison-runtime-observation/v1', authenticated: false, provider: 'codex', requested_model: requestedModel, requested_effort: 'low', reported_remote_model: null, reported_remote_backend: null, executable_sha256: 'a'.repeat(64), ...source, argv_sha256: 'b'.repeat(64), prompt_sha256: 'c'.repeat(64), fixture_identity_sha256: fixtureHash, transcript_sha256: textHash(run.stdout), trace_sha256: textHash(JSON.stringify(run.trace)) });
  for (const pair of results) {
    for (const side of ['A', 'B']) {
      const run = pair.runs[side]; Object.assign(run, makeTrace(run.trace.text, run.trace.tools));
      run.runtime_receipt = receipt(run, model, textHash(JSON.stringify(identities[side])));
    }
    const j = pair.judgment;
    const blind = { winner: j.winner === 'tie' ? 'tie' : pair.judge_order[0] === j.winner ? 'left' : 'right', reason: j.reason, scores: { left: j.scores[pair.judge_order[0]], right: j.scores[pair.judge_order[1]] } };
    Object.assign(j, makeTrace(JSON.stringify(blind)));
    j.runtime_receipt = receipt(j, judgeModel, null);
  }
}

function addSyntheticHermesReceipts(results, identities, model, judgeModel, adapter, plan) {
  const scenarios = new Map(plan.pairs.map(pair => [pair.scenario.id, pair.scenario]));
  const makeTrace = (text, requestedModel, tools = []) => {
    const events = [{ type: 'system', subtype: 'init', model: requestedModel, session_id: 'synthetic', timestamp: 1 }];
    for (const [index, tool] of tools.entries()) {
      const id = `tool-${index}`;
      events.push({ type: 'tool_use', name: 'terminal', input: { command: 'aiwg discover "synthetic evidence"' }, tool_call_id: id, timestamp: 2 },
        { type: 'tool_result', name: 'terminal', output: JSON.stringify(tool.output ?? tool), duration_ms: 1, is_error: false, tool_call_id: id, timestamp: 3 });
    }
    events.push({ type: 'text', text, timestamp: 4 }, { type: 'result', session_id: 'synthetic', exit_code: 0, text,
      tokens: { input: 1, output: 1, total: 2, cache_read: 0, cache_write: 0 }, duration_ms: 1, timestamp: 5 });
    const stdout = events.map(JSON.stringify).join('\n');
    return { stdout, trace: parseHermesStream(stdout, { judge: tools.length === 0 && requestedModel === judgeModel, expectedModel: requestedModel }) };
  };
  const receipt = (run, requestedModel, fixtureHash, effort) => ({ schema: 'aiwg-comparison-runtime-observation/v1', authenticated: false,
    provider: 'hermes', requested_model: requestedModel, requested_provider: 'fixture-provider', requested_effort: effort, hermes_version: '0.21.6+387.gdce1e9b',
    reported_remote_model: null, reported_remote_backend: null, qualification_authenticated: false,
    qualification_id: 'synthetic-qualification', qualification_controller: 'synthetic-controller', qualification_producer: 'synthetic-producer',
    launcher_sha256: 'a'.repeat(64), hermes_executable_sha256: 'b'.repeat(64), boundary_profile_sha256: 'c'.repeat(64),
    boundary_receipt_sha256: 'd'.repeat(64), adapter_source_sha256: sha256(adapter),
    argv_sha256: textHash(JSON.stringify(buildHermesArgs({ model: requestedModel, provider: 'fixture-provider', effort, judge: requestedModel === judgeModel }))),
    prompt_sha256: 'f'.repeat(64), fixture_identity_sha256: fixtureHash, transcript_sha256: textHash(run.stdout), trace_sha256: textHash(JSON.stringify(run.trace)) });
  for (const pair of results) {
    for (const side of ['A', 'B']) {
      const run = pair.runs[side]; Object.assign(run, makeTrace(run.trace.text, model, run.trace.tools));
      run.assertions = evaluateAssertions(scenarios.get(pair.id).assertions, run.trace); run.passed = run.assertions.length > 0 && run.assertions.every(item => item.pass);
      run.runtime_receipt = receipt(run, model, textHash(JSON.stringify(identities[side])), 'low');
    }
    const j = pair.judgment;
    const blind = { winner: j.winner === 'tie' ? 'tie' : pair.judge_order[0] === j.winner ? 'left' : 'right', reason: j.reason, scores: { left: j.scores[pair.judge_order[0]], right: j.scores[pair.judge_order[1]] } };
    Object.assign(j, makeTrace(JSON.stringify(blind), judgeModel)); j.runtime_receipt = receipt(j, judgeModel, null, 'medium');
  }
}

function comparisonFixture(candidate, { provider = 'claude', n = 2, regression = false } = {}) {
  const root = temp(), subject = path.join(root, 'synthetic-contract-subject.mjs'), judge = path.join(root, 'synthetic-contract-judge.mjs');
  fs.writeFileSync(subject, 'export default async function subject() {}\n');
  fs.writeFileSync(judge, 'export default async function judge() {}\n');
  const model = `${provider}-subject-20261001`, judgeModel = `${provider}-judge-20261002`;
  const plan = comparisonPlan([scenario()], { provider, model, judgeModel, n, seed: 'release-seed' });
  const results = plan.pairs.map((pair, index) => ({ id: pair.scenario.id, domain: pair.scenario.domain,
    repetition: pair.repetition, order: pair.order, judge_order: pair.judge_order, suspected_cause: 'test',
    runs: Object.fromEntries(['A', 'B'].map(side => {
      const trace = { text: regression && index === 0 && side === 'B' ? '{"action":"omit"}' : '{"action":"follow"}',
        tools: [], completed: true, failed: false };
      const assertions = evaluateAssertions(pair.scenario.assertions, trace);
      return [side, { model, passed: assertions.length > 0 && assertions.every(assertion => assertion.pass), error: null,
        assertions, tool_stats: { fetched: [], discovery_calls: 0 }, trace, usage: {} }];
    })),
    judgment: { model: judgeModel, winner: regression && index === 0 ? 'A' : 'tie', reason: 'Synthetic contract evidence; not live execution.',
      scores: { A: scores(4), B: scores(regression && index === 0 ? 3 : 4) } }, judge_error: null }));
  const identities = {
    A: { spec: 'aiwg@2026.10.2', package_version: '2026.10.2', tarball_sha256: null,
      deployed_context_sha256: '1'.repeat(64), package_tree_sha256: '2'.repeat(64), installation_lock_sha256: '3'.repeat(64) },
    B: { spec: `tarball:/release/${candidate.package_tarball}`, package_version: version,
      tarball_sha256: candidate.package_tarball_sha256, deployed_context_sha256: '4'.repeat(64),
      package_tree_sha256: '5'.repeat(64), installation_lock_sha256: '6'.repeat(64) },
  };
  if (provider === 'codex') {
    const adapter = path.resolve('tools/rules/release-compare-codex.mjs');
    addSyntheticCodexReceipts(results, identities, model, judgeModel, adapter);
    return syntheticCodexReport(root, candidate, plan, results, identities, adapter);
  }
  if (provider === 'hermes') {
    const adapter = path.resolve('tools/rules/release-compare-hermes.mjs');
    addSyntheticHermesReceipts(results, identities, model, judgeModel, adapter, plan);
    return syntheticCodexReport(root, candidate, plan, results, identities, adapter);
  }
  const report = { ...comparisonReport(plan, results, identities), fixture_inputs: { A: 'aiwg@2026.10.2', B: identities.B.spec },
    bundles: ['sdlc', 'security-engineering'], adapters: { subject, judge } };
  const file = path.join(root, `${provider}.json`); fs.writeFileSync(file, JSON.stringify(report));
  return { root, file, report, plan, binding: verifyComparisonReport({ file, report, plan, candidate,
    baselineVersion: '2026.10.2', expectedBundles: report.bundles }) };
}

function syntheticCodexReport(root, candidate, plan, results, identities, adapter) {
  const report = { ...comparisonReport(plan, results, identities), fixture_inputs: { A: 'aiwg@2026.10.2', B: identities.B.spec }, bundles: ['sdlc', 'security-engineering'], adapters: { subject: adapter, judge: adapter } };
  const file = path.join(root, 'codex.json'); fs.writeFileSync(file, JSON.stringify(report));
  return { root, file, report, plan, binding: verifyComparisonReport({ file, report, plan, candidate, baselineVersion: '2026.10.2', expectedBundles: report.bundles }) };
}

function candidateApproval(fixture, binding, { dispositions, extra = {} } = {}) {
  const candidate = { repository, commit, rc_tag: rcTag, rc_tag_object_sha: rcObject, stable_tag: stableTag,
    stable_tag_object_sha: stableObject, workflow_id: 73, run_id: 12, run_attempt: 1,
    artifact_id: 44, artifact_sha256: sha256(fixture.archivePath),
    manifest_sha256: fixture.candidate.manifest_sha256, package_version: version,
    package_tarball_sha256: fixture.candidate.package_tarball_sha256 };
  const reports = [Object.fromEntries(Object.entries(binding).filter(([key]) => key !== 'regressions'))];
  const defaultDispositions = binding.regressions.map(item => ({ ...item, decision: 'accept',
    reason: 'Maintainer accepts this exact measured regression.', evidence: 'Reviewed retained transcripts and assertions.' }));
  return { schema: RELEASE_APPROVAL_SCHEMA, repository, decision: 'approve', candidate, reports,
    dispositions: dispositions ?? defaultDispositions, ...extra };
}

export { temp, repoRoot, version, repository, commit, rcObject, stableObject, rcTag, stableTag, signedTags, candidateFixture, apiData, clientFor, acquire, quarterlyReceipt, scores, textHash, addSyntheticCodexReceipts, addSyntheticHermesReceipts, comparisonFixture, candidateApproval };
