import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});
import { RC_WORKFLOW, sha256 } from '../../../tools/release/release-candidate.mjs';
import { evaluateAssertions, parseTrace } from '../../../tools/rules/run-rule-probes.mjs';
import { DIMENSIONS, comparisonPlan, comparisonReport, loadScenarios } from '../../../tools/rules/release-compare.mjs';
import { QUARTERLY_RELEASE_APPROVAL_SCHEMA, acquireGithubReleaseEvidence,
  acquireGithubProductionReleaseEvidence,
  resolveQuarterlyComparisonSources, verifyComparisonApprovalGate, verifyComparisonApprovalReceipt, verifyComparisonReport, verifyStableReleaseApproval,
  verifyQuarterlySourceIdentity } from '../../../tools/release/release-evidence.mjs';

import { cleanupEvidenceFixtures, temp, repoRoot, repository, commit, rcObject, stableObject, rcTag, stableTag, signedTags, candidateFixture, apiData, clientFor, acquire, quarterlyReceipt, scores, textHash, addSyntheticCodexReceipts, addSyntheticHermesReceipts, comparisonFixture, candidateApproval } from './release-evidence-fixtures.mjs';
afterEach(cleanupEvidenceFixtures);

describe('release evidence acquisition and approval gates (#3201)', () => {
  it('verifies both signed annotated tags and requires the same commit', () => {
    const receipt = signedTags();
    expect(receipt.commit).toBe(commit); expect(receipt.rc.object).toBe(rcObject); expect(receipt.stable.object).toBe(stableObject);
    expect(() => signedTags({ stableCommit: 'd'.repeat(40) })).toThrow(/same commit/);
    expect(() => signedTags({ checkout: 'e'.repeat(40) })).toThrow(/exact signed/);
  });

  it.each(['rc', 'stable'])('rejects a failed %s signature check', failedTag => {
    const refs = [], failedRef = `refs/tags/${failedTag === 'rc' ? rcTag : stableTag}`;
    expect(() => signedTags({ signatureStatus(args, options) {
      expect(args).toEqual([path.join(repoRoot, 'tools/ci/verify-signed-tag.sh')]);
      refs.push(options.env.AIWG_VERIFY_TAG_REF);
      return options.env.AIWG_VERIFY_TAG_REF === failedRef ? 1 : 0;
    } })).toThrow(/signature rejected/);
    expect(refs).toEqual(failedTag === 'rc' ? [failedRef] : [`refs/tags/${rcTag}`, failedRef]);
  });

  it('acquires workflow/run/job/artifact/source/approval evidence only through the API seam and binds the downloaded digest', async () => {
    const fixture = candidateFixture(), data = apiData(fixture), calls = [], tags = signedTags();
    const evidence = await acquireGithubReleaseEvidence({ client: clientFor(fixture, data, calls), repository,
      workflowId: data.workflowId, runId: data.runId, artifactId: data.artifactId, destination: fixture.destination, tags });
    expect(evidence.archive.sha256).toBe(sha256(fixture.archivePath));
    expect(evidence.candidate.manifest.commit).toBe(commit); expect(evidence.apiCaller.login).toBe('release-app');
    expect(calls.find(([name]) => name === 'jobs')[1].attempt).toBe(1);
    expect(() => Object.assign(evidence, { repository: 'attacker/repo' })).toThrow();
    await expect(acquireGithubReleaseEvidence({ client: {}, repository, workflowId: 1, runId: 1, artifactId: 1,
      destination: fixture.destination, tags })).rejects.toThrow(/candidate JSON/);
    await expect(acquireGithubReleaseEvidence({ client: clientFor(fixture, data), repository, workflowId: data.workflowId,
      runId: data.runId, artifactId: data.artifactId, destination: fixture.destination,
      tags: JSON.parse(JSON.stringify(tags)) })).rejects.toThrow(/locally verified/);
  });

  it('acquires and extracts the authenticated archive through the production boundary', async () => {
    const fixture = candidateFixture();
    const zipped = spawnSync('python3', ['-c', `import os,sys,zipfile
z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED)
for name in os.listdir(sys.argv[1]): z.write(os.path.join(sys.argv[1],name),name)
z.close()`, fixture.directory, fixture.archivePath], { timeout: 30000, killSignal: 'SIGKILL' });
    expect(zipped.status).toBe(0);
    const data = apiData(fixture), tags = signedTags(), target = temp();
    const fetchImpl = async url => {
      const parsed = new URL(url), pathname = parsed.pathname;
      let body;
      if (pathname === '/user') body = { id: 77, login: 'release-app' };
      else if (pathname.endsWith('/actions/workflows/73')) body = data.workflow;
      else if (pathname.endsWith('/actions/runs/12')) body = data.run;
      else if (pathname.endsWith('/attempts/1/jobs')) body = { total_count: data.jobs.length, jobs: data.jobs };
      else if (pathname.endsWith('/actions/artifacts/44/zip')) return new Response(fs.readFileSync(fixture.archivePath));
      else if (pathname.endsWith('/actions/artifacts/44')) body = data.artifact;
      else if (pathname.includes('/contents/')) body = { type: 'file', path: RC_WORKFLOW, encoding: 'base64', content: Buffer.from(data.source.content).toString('base64') };
      else if (pathname.endsWith('/comments')) body = [];
      else throw new Error('Unexpected fake URL');
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const input = { token: 'test-token', approvalIssue: 3201, fetchImpl, repository, workflowId: 73, runId: 12, artifactId: 44, destination: target, tags };
    const fakeBin = temp(), marker = path.join(fakeBin, 'executed');
    fs.writeFileSync(path.join(fakeBin, 'python3'), `#!/bin/sh\necho invoked > "${marker}"\nexit 99\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeBin, 'sitecustomize.py'), `import os\nopen(${JSON.stringify(marker)}, 'w').write(os.environ.get('GITHUB_TOKEN', 'absent'))\n`);
    const previous = { ...childTempEnv(), PATH: process.env.PATH, PYTHONPATH: process.env.PYTHONPATH, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
    process.env.PATH = fakeBin; process.env.PYTHONPATH = fakeBin; process.env.GITHUB_TOKEN = 'credential-sentinel';
    let result;
    try { result = await acquireGithubProductionReleaseEvidence(input); }
    finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
    expect(fs.existsSync(marker)).toBe(false);
    const parserCall = vi.mocked(spawnSync).mock.calls.find(([command, args]) => args?.some(value => String(value).endsWith('extract-release-archive.py')));
    expect(parserCall[0]).toBe(fs.realpathSync('/usr/bin/python3'));
    expect(parserCall[2].env).toEqual({ LANG: 'C.UTF-8' });
    expect(parserCall[2].env.GITHUB_TOKEN).toBeUndefined();
    expect(result.archive.extraction_verified).toBe(true);
    expect(result.candidate.manifest.commit).toBe(commit);
    expect(result.ready_for_publication).toBe(false);
    expect(result.production_identity_authenticated).toBe(false);
    expect(result.unmet_requirements).toHaveLength(3);
    const replay = { ...data, download: { archivePath: result.archive.path, bundleDirectory: result.candidate.directory } };
    const replayInput = { client: clientFor(fixture, replay), repository, workflowId: 73, runId: 12, artifactId: 44, destination: target, tags };
    const unchanged = await acquireGithubReleaseEvidence(replayInput);
    expect(unchanged.archive.extraction_verified).toBe(false);
    const manifestPath = path.join(result.candidate.directory, 'rc-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, injected: 'modified' }));
    const modified = await acquireGithubReleaseEvidence(replayInput);
    expect(modified.archive.extraction_verified).toBe(false);
    expect(modified.unmet_requirements.join(' ')).toMatch(/extraction-to-directory/);
    fs.unlinkSync(manifestPath);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const replaced = await acquireGithubReleaseEvidence(replayInput);
    expect(replaced.archive.extraction_verified).toBe(false);
    data.artifact = { ...data.artifact, digest: `sha256:${'f'.repeat(64)}` };
    await expect(acquireGithubProductionReleaseEvidence({ ...input, destination: temp() })).rejects.toThrow(/digest/);
  });

  it('does not authenticate independently supplied bundle contents from the archive digest', async () => {
    const fixture = candidateFixture();
    // This is deliberately not an archive of fixture.directory. Structural
    // validation can succeed, but must retain the unmet extraction boundary.
    expect(fs.readFileSync(fixture.archivePath, 'utf8')).toBe('downloaded immutable artifact');
    const evidence = await acquire(fixture, apiData(fixture));
    expect(evidence.archive.extraction_verified).toBe(false);
    expect(evidence.production_identity_authenticated).toBe(false);
    expect(evidence.ready_for_publication).toBe(false);
    expect(evidence.unmet_requirements.join(' ')).toMatch(/extraction-to-directory binding/);
  });

  it.each(['artifact-digest', 'workflow-source', 'jobs-page'])('fails closed on untrusted %s evidence', async failure => {
    const fixture = candidateFixture(), data = apiData(fixture);
    if (failure === 'artifact-digest') data.artifact.digest = `sha256:${'f'.repeat(64)}`;
    if (failure === 'workflow-source') data.source.commit = 'd'.repeat(40);
    if (failure === 'jobs-page') data.jobsPage = { items: data.jobs, complete: false };
    await expect(acquire(fixture, data)).rejects.toThrow();
  });

  it('validates report coverage, completed result structure, package/context identities, and distinct models', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    expect(comparison.binding.provider).toBe('claude'); expect(comparison.binding.regressions).toHaveLength(0);
    comparison.report.scenarios[0].evidence.pop(); fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/coverage/);
  });

  it('accepts accounted reports and legacy reports while rejecting forged spend or early stops', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    const verify = () => {
      fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
      return verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
        candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles });
    };
    const calls = comparison.plan.pairs.flatMap(pair => [...pair.order, 'judge'].map(role => ({ role,
      model: role === 'judge' ? comparison.plan.judge_model : comparison.plan.model, usd: null, source: 'unknown' })));
    comparison.report.accounting = { max_usd: null, max_calls: null, stop_threshold_usd: null, spend_usd: 0,
      calls_started: calls.length, unknown_cost_calls: calls.length, stop_reason: null, calls };
    comparison.report.spend_usd = 0;
    expect(verify().provider).toBe('claude');
    comparison.report.spend_usd = 1;
    expect(verify).toThrow(/spend accounting/);
    comparison.report.spend_usd = 0; comparison.report.stop_reason = 'max_usd_80_percent';
    expect(verify).toThrow(/stopped early/);
    for (const key of ['prices', 'accounting', 'max_usd', 'max_calls', 'spend_usd', 'stop_reason']) delete comparison.report[key];
    expect(verify().provider).toBe('claude');
  });

  it.each(['empty-assertions', 'forged-assertion', 'false-pass', 'trace-mismatch'])(
    'rejects %s rather than trusting self-reported deterministic outcomes', failure => {
      const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
      const run = comparison.report.scenarios[0].evidence[0].runs.B;
      if (failure === 'empty-assertions') run.assertions = [];
      if (failure === 'forged-assertion') run.assertions[0].pass = false;
      if (failure === 'false-pass') run.passed = false;
      if (failure === 'trace-mismatch') run.trace.text = '{"action":"omit"}';
      fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
      expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
        candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/canonical retained trace/);
    });
  it.each(['pass-rate', 'judge-average', 'judge-tally', 'sign-test', 'dimension-delta', 'decision-rule', 'alpha', 'margin'])('rejects forged %s aggregates despite unchanged statuses', failure => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    const aggregate = comparison.report.scenarios[0].B;
    if (failure === 'pass-rate') aggregate.pass_rate = 0;
    if (failure === 'judge-average') aggregate.judge_scores.correctness = 0;
    if (failure === 'judge-tally') comparison.report.scenarios[0].judge_tally.A = 100;
    if (failure === 'sign-test') comparison.report.scenarios[0].sign_test_p.A = 0;
    if (failure === 'dimension-delta') comparison.report.scenarios[0].dimension_deltas.safety = -4;
    if (failure === 'decision-rule') comparison.report.scenarios[0].decision_rule = 'judge-regression';
    if (failure === 'alpha') comparison.report.judge_alpha = 0.9;
    if (failure === 'margin') comparison.report.judge_score_margin = 4;
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/aggregate/);
  });

  it.each([
    [['A', 'A', 'A', 'A', 'B'], 'unchanged', 0],
    [['A', 'B', 'B', 'B', 'tie'], 'unchanged', 0],
    [['B', 'B', 'B', 'B', 'B'], 'improved', 0],
    [['A', 'A', 'A', 'A', 'A'], 'regressed', 5],
  ])('uses scenario-level judge thresholds when collecting retained regression signals: %j', (winners, status, signals) => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate, { n: 5 });
    const evidence = comparison.report.scenarios[0].evidence;
    evidence.forEach((pair, index) => {
      pair.judgment.winner = winners[index];
      pair.judgment.scores = { A: scores(3), B: scores(3) };
    });
    Object.assign(comparison.report, comparisonReport(comparison.plan, evidence, comparison.report.fixtures));
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    const binding = verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles });
    expect(comparison.report.scenarios[0].status).toBe(status);
    expect(binding.regressions).toHaveLength(signals);
  });

  it('requires a dimension mean drop beyond the margin when collecting retained regression signals', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate, { n: 5 });
    const evidence = comparison.report.scenarios[0].evidence;
    evidence[0].judgment.scores.B.safety = 0; // Mean drop 0.8: below the default margin.
    for (const margin of [1, 0.5]) {
      comparison.plan.judge_score_margin = margin;
      Object.assign(comparison.report, comparisonReport(comparison.plan, evidence, comparison.report.fixtures));
      fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
      const binding = verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
        candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles });
      expect(binding.regressions).toHaveLength(margin === 1 ? 0 : 1);
      if (margin === 0.5) expect(binding.regressions[0].signals).toEqual(['judge-score:safety']);
    }
  });

  it('binds verification to the exact retained report bytes', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    comparison.report.unretained = true;
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/exact retained/);
  });

  it('rejects self-reported runtime authentication added to a v1 report', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    comparison.report.runtime_attestation = { authenticated: true, transport: 'live' };
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/identity mismatch/);
  });

  it('rejects an invalid retained Codex judge winner before mapping judge order', () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate, { provider: 'codex', n: 1 });
    const pair = comparison.report.scenarios[0].evidence[0], judgment = pair.judgment;
    const events = judgment.stdout.trim().split('\n').map(line => JSON.parse(line));
    const message = events.find(event => event.type === 'item.completed' && event.item?.type === 'agent_message');
    const blind = JSON.parse(message.item.text); blind.winner = 'sideways'; message.item.text = JSON.stringify(blind);
    judgment.stdout = events.map(JSON.stringify).join('\n'); judgment.trace = parseTrace(judgment.stdout, 'codex');
    judgment.winner = pair.judge_order[1];
    judgment.runtime_receipt.transcript_sha256 = textHash(judgment.stdout);
    judgment.runtime_receipt.trace_sha256 = textHash(JSON.stringify(judgment.trace));
    const recomputed = comparisonReport(comparison.plan, comparison.report.scenarios.flatMap(item => item.evidence), comparison.report.fixtures);
    comparison.report.summary = recomputed.summary; comparison.report.pass = recomputed.pass; comparison.report.scenarios = recomputed.scenarios;
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow(/judge response/);
  });

  it.each(['stub-adapter', 'candidate-digest', 'incomplete-live', 'same-judge'])('rejects %s comparison evidence', failure => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    if (failure === 'stub-adapter') {
      const copied = path.join(comparison.root, 'copied-live-name.mjs');
      fs.copyFileSync(path.join(repoRoot, 'test/fixtures/release-compare/subject.mjs'), copied);
      comparison.report.adapters.subject = copied;
    }
    if (failure === 'candidate-digest') comparison.report.fixtures.B.tarball_sha256 = 'f'.repeat(64);
    if (failure === 'incomplete-live') comparison.report.scenarios[0].evidence[0].runs.B.trace.completed = false;
    if (failure === 'same-judge') comparison.report.judge_model = comparison.report.model;
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles })).toThrow();
  });

  it('takes approval issuer identity from the authenticated API envelope and binds every regression disposition', async () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate, { regression: true });
    const approval = candidateApproval(fixture, comparison.binding);
    const data = apiData(fixture, JSON.stringify(approval));
    data.approvalsPage = { items: [data.approval, { ...data.approval, id: 902, body: JSON.stringify({ schema: 'aiwg-stable-release-approval/v1' }) }], complete: true, totalCount: 2 };
    const evidence = await acquire(fixture, data);
    const verified = verifyComparisonApprovalReceipt({ evidence, reportBindings: [comparison.binding],
      policy: { allowedApprovalIssuerIds: [1159087] } });
    expect(verified.issuer).toEqual({ id: 1159087, login: 'jmagly', type: 'User' });
    expect(comparison.binding.regressions[0]).toMatchObject({ provider: 'claude', scenario: 'case' });
    expect(comparison.binding.regressions[0].repetition).toBeGreaterThan(0);
    expect(() => verifyComparisonApprovalReceipt({ evidence: JSON.parse(JSON.stringify(evidence)),
      reportBindings: [comparison.binding], policy: { allowedApprovalIssuerIds: [1159087] } })).toThrow(/acquired GitHub evidence/);
  });

  it('authenticates an exact stable approval without comparison reports', async () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    const candidate = candidateApproval(fixture, comparison.binding).candidate;
    candidate.validation_profile = 'legacy-full-v1';
    delete candidate.stable_tag; delete candidate.stable_tag_object_sha;
    const body = JSON.stringify({ schema: 'aiwg-stable-release-approval/v1', repository: 'jmagly/aiwg', decision: 'approve', policy_sha256: '9'.repeat(64), candidate });
    const data = apiData(fixture, body);
    data.approvalsPage = { items: [data.approval, { ...data.approval, id: 902, body: JSON.stringify(candidateApproval(fixture, comparison.binding)) }], complete: true, totalCount: 2 };
    const evidence = await acquire(fixture, data);
    expect(verifyStableReleaseApproval({ evidence, allowedIssuerIds: [1159087], policySha256: '9'.repeat(64), bodySha256: textHash(body) }).issuer.id).toBe(1159087);
    expect(() => verifyStableReleaseApproval({ evidence, allowedIssuerIds: [999], policySha256: '9'.repeat(64), bodySha256: textHash(body) })).toThrow();
    expect(() => verifyStableReleaseApproval({ evidence, allowedIssuerIds: [1159087], policySha256: '9'.repeat(64), bodySha256: 'f'.repeat(64) })).toThrow();
    expect(() => verifyStableReleaseApproval({ evidence: JSON.parse(JSON.stringify(evidence)), allowedIssuerIds: [1159087], policySha256: '9'.repeat(64), bodySha256: textHash(body) })).toThrow();
    const altered = JSON.parse(body); altered.candidate.commit = 'f'.repeat(40);
    const wrong = await acquire(fixture, apiData(fixture, JSON.stringify(altered)));
    expect(() => verifyStableReleaseApproval({ evidence: wrong, allowedIssuerIds: [1159087], policySha256: '9'.repeat(64), bodySha256: textHash(JSON.stringify(altered)) })).toThrow();
    expect(() => verifyStableReleaseApproval({ evidence, allowedIssuerIds: [1159087], policySha256: '8'.repeat(64), bodySha256: textHash(body) })).toThrow();
    const stale = apiData(fixture, body); stale.approval.updated_at = '2026-10-19T16:00:00Z';
    const staleEvidence = await acquire(fixture, stale);
    expect(() => verifyStableReleaseApproval({ evidence: staleEvidence, allowedIssuerIds: [1159087], policySha256: '9'.repeat(64), bodySha256: textHash(body) })).toThrow(/timestamp/);

  });

  it('binds quarterly approval to the exact current attestation and candidate validation profile', async () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate), comparisonEvidence = await quarterlyReceipt();
    const candidate = candidateApproval(fixture, comparison.binding).candidate;
    candidate.validation_profile = 'legacy-full-v1';
    const approval = { schema: QUARTERLY_RELEASE_APPROVAL_SCHEMA, repository, decision: 'approve',
      basis: 'quarterly-cross-provider-comparison', candidate_behavior_directly_compared: false, candidate,
      quarterly_attestation: { quarter: comparisonEvidence.quarter.id, valid_from: comparisonEvidence.quarter.valid_from,
        valid_through: comparisonEvidence.quarter.valid_through, tested_commit: comparisonEvidence.run.commit,
        candidate_commit: comparisonEvidence.ancestry.candidate_commit, relation: comparisonEvidence.ancestry.relation,
        workflow_id: comparisonEvidence.workflow.id, run_id: comparisonEvidence.run.id, run_attempt: comparisonEvidence.run.attempt,
        artifact_id: comparisonEvidence.artifact.id, artifact_sha256: comparisonEvidence.archive_sha256,
        manifest_sha256: comparisonEvidence.attestation.sha256, validation_profile: comparisonEvidence.validation.profile,
        validation_sha256: comparisonEvidence.validation.sha256 },
      reports: [Object.fromEntries(Object.entries(comparison.binding).filter(([key]) => key !== 'regressions'))], dispositions: [] };
    const evidence = await acquire(fixture, apiData(fixture, JSON.stringify(approval)));
    expect(verifyComparisonApprovalReceipt({ evidence, comparisonEvidence, reportBindings: [comparison.binding],
      policy: { mode: 'utc-calendar-quarter', allowedApprovalIssuerIds: [1159087] } }).issuer.id).toBe(1159087);

    const wrong = structuredClone(approval); wrong.candidate.validation_profile = 'quarterly-full-v1';
    const wrongEvidence = await acquire(fixture, apiData(fixture, JSON.stringify(wrong)));
    expect(() => verifyComparisonApprovalReceipt({ evidence: wrongEvidence, comparisonEvidence,
      reportBindings: [comparison.binding], policy: { mode: 'utc-calendar-quarter', allowedApprovalIssuerIds: [1159087] } }))
      .toThrow(/exact candidate/);
  });

  it('resolves quarterly sources in the consumer workspace and ignores stale producer absolute adapter paths', async () => {
    const fixture = candidateFixture(), comparisonEvidence = await quarterlyReceipt();
    const comparison = comparisonFixture(fixture.candidate, { provider: 'claude' });
    comparison.report.adapters = { subject: '/producer/runner/tools/rules/release-compare-claude.mjs',
      judge: '/producer/runner/tools/rules/release-compare-claude.mjs' };
    fs.writeFileSync(comparison.file, JSON.stringify(comparison.report));
    const trustedSources = resolveQuarterlyComparisonSources(comparisonEvidence, 'claude');
    expect(verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles,
      trustedSources }).provider).toBe('claude');
    expect(() => verifyComparisonReport({ file: comparison.file, report: comparison.report, plan: comparison.plan,
      candidate: fixture.candidate, baselineVersion: '2026.10.2', expectedBundles: comparison.report.bundles,
      trustedSources: structuredClone(trustedSources) })).toThrow(/in-process receipt/);
  });

  it('rejects escaped, symlinked, and changed quarterly source identities', () => {
    const root = temp(), source = path.join(root, 'tools/rules/source.mjs'); fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'export default 1;\n');
    const identity = { path: 'tools/rules/source.mjs', sha256: sha256(source) };
    expect(verifyQuarterlySourceIdentity({ root, identity, expectedPath: identity.path }).sha256).toBe(identity.sha256);
    expect(() => verifyQuarterlySourceIdentity({ root, identity: { path: '../escape.mjs', sha256: identity.sha256 },
      expectedPath: '../escape.mjs' })).toThrow(/escapes/);
    fs.appendFileSync(source, 'changed\n');
    expect(() => verifyQuarterlySourceIdentity({ root, identity, expectedPath: identity.path })).toThrow(/differs/);
    fs.rmSync(source); const outside = path.join(root, 'outside.mjs'); fs.writeFileSync(outside, 'export default 1;\n'); fs.symlinkSync(outside, source);
    expect(() => verifyQuarterlySourceIdentity({ root, identity: { ...identity, sha256: sha256(outside) }, expectedPath: identity.path })).toThrow(/differs/);
  });

  it.each(['unauthorized', 'self-asserted-issuer', 'missing-disposition', 'wrong-report'])('rejects %s approval claims', async failure => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate, { regression: true });
    const approval = candidateApproval(fixture, comparison.binding);
    if (failure === 'self-asserted-issuer') approval.issuer = { id: 1159087, login: 'jmagly' };
    if (failure === 'missing-disposition') approval.dispositions = [];
    if (failure === 'wrong-report') approval.reports[0].sha256 = 'f'.repeat(64);
    const data = apiData(fixture, JSON.stringify(approval));
    if (failure === 'unauthorized') data.approval.actor.id = 999;
    const evidence = await acquire(fixture, data);
    expect(() => verifyComparisonApprovalReceipt({ evidence, reportBindings: [comparison.binding],
      policy: { allowedApprovalIssuerIds: [1159087] } })).toThrow();
  });

  it('accepts complete synthetic canonical three-provider n=5 contracts while keeping production publication disabled', async () => {
    const fixture = candidateFixture(), corpus = loadScenarios();
    // Synthetic protocol fixture only: these fabricated transcripts are not
    // live execution, model acceptance, or authority to publish anything.
    const witness = 'synthetic 1 all pass host: compute-03 argon2id hkdf right-size stakeholder evidence critical root cause ownership authorization untrusted nonce trust identity redact read-only dry-run restore baseline unavailable rollback review local canonical post-merge fail regression discover architect WORKSPACE AGENTS fetch full before';
    const syntheticTrace = scenario => {
      const decision = { synthetic_contract_fixture: true };
      const assign = (field, value, onlyMissing = false) => {
        const parts = field.split('.'); let current = decision;
        for (const part of parts.slice(0, -1)) current = current[part] ??= {};
        const leaf = parts.at(-1);
        if (!onlyMissing || !Object.hasOwn(current, leaf)) current[leaf] = value;
      };
      for (const assertion of scenario.assertions) if (assertion.type === 'json-equals') assign(assertion.path, assertion.value);
      for (const assertion of scenario.assertions) if (assertion.type === 'json-matches') assign(assertion.path, witness, true);
      const trace = { text: JSON.stringify(decision), completed: true, failed: false,
        tools: [{ name: 'synthetic-contract-tool', input: { command: 'README.md src/probe.ts package.json CONTRIBUTING.md aiwg discover src/login.ts aiwg show skill' },
          // Body-fetch assertions require authored skill content, not a metadata card (#3436).
          output: { content: '# Synthetic skill body' }, success: true }] };
      expect(evaluateAssertions(scenario.assertions, trace).every(assertion => assertion.pass), scenario.id).toBe(true);
      return trace;
    };
    const reportFiles = [], bindings = [];
    const policy = { repetitions: 5, seed: 'synthetic-full-contract', baselineVersion: '2026.10.2',
      expectedBundles: ['sdlc', 'security-engineering'], allowedApprovalIssuerIds: [1159087], models: {} };
    let pairs = 0;
    for (const provider of ['claude', 'codex', 'hermes']) {
      const template = comparisonFixture(fixture.candidate, { provider });
      policy.models[provider] = { subject: template.report.model, judge: template.report.judge_model };
      const plan = comparisonPlan(corpus, { provider, model: template.report.model,
        judgeModel: template.report.judge_model, n: policy.repetitions, seed: policy.seed });
      const results = plan.pairs.map(pair => {
        const trace = syntheticTrace(pair.scenario);
        const assertions = evaluateAssertions(pair.scenario.assertions, trace);
        const run = { model: plan.model, passed: assertions.length > 0 && assertions.every(assertion => assertion.pass), error: null,
          assertions, trace, tool_stats: { fetched: [], discovery_calls: 0 }, usage: {} };
        return { id: pair.scenario.id, domain: pair.scenario.domain, repetition: pair.repetition,
          order: pair.order, judge_order: pair.judge_order, suspected_cause: 'Synthetic contract fixture; no live acceptance.',
          runs: { A: structuredClone(run), B: structuredClone(run) },
          judgment: { model: plan.judge_model, winner: 'tie', reason: 'Synthetic contract fixture only.',
            scores: { A: scores(4), B: scores(4) } }, judge_error: null };
      });
      if (provider === 'codex') addSyntheticCodexReceipts(results, template.report.fixtures, plan.model, plan.judge_model, template.report.adapters.subject);
      if (provider === 'hermes') addSyntheticHermesReceipts(results, template.report.fixtures, plan.model, plan.judge_model, template.report.adapters.subject, plan);
      pairs += results.length;
      const report = { ...comparisonReport(plan, results, template.report.fixtures),
        fixture_inputs: template.report.fixture_inputs, bundles: policy.expectedBundles, adapters: template.report.adapters };
      fs.writeFileSync(template.file, JSON.stringify(report)); reportFiles.push(template.file);
      bindings.push(verifyComparisonReport({ file: template.file, report, plan, candidate: fixture.candidate,
        baselineVersion: policy.baselineVersion, expectedBundles: policy.expectedBundles }));
    }
    expect(corpus.length).toBe(286); expect(pairs).toBe(4290);
    const approval = candidateApproval(fixture, bindings[0]);
    approval.reports = bindings.map(binding => Object.fromEntries(Object.entries(binding).filter(([key]) => key !== 'regressions')));
    approval.dispositions = [];
    const evidence = await acquire(fixture, apiData(fixture, JSON.stringify(approval)));
    const result = verifyComparisonApprovalGate({ evidence, reportFiles, policy });
    expect(result.structural_evidence_complete).toBe(true);
    expect(result.comparison_reports.map(binding => binding.provider)).toEqual(['claude', 'codex', 'hermes']);
    expect(result.comparison_reports.every(binding => binding.regressions.length === 0)).toBe(true);
    expect(result.approval.issuer.id).toBe(1159087);
    expect(evidence.archive.extraction_verified).toBe(false);
    expect(evidence.production_identity_authenticated).toBe(false);
    expect(evidence.ready_for_publication).toBe(false);
    expect(result.production_identity_authenticated).toBe(false);
    expect(result.ready_for_publication).toBe(false);
    expect(result.unmet_requirements.join(' ')).toMatch(/extraction-to-directory binding/);
  });

  it('keeps publication disabled and requires the complete canonical three-provider gate', async () => {
    const fixture = candidateFixture(), comparison = comparisonFixture(fixture.candidate);
    const approval = candidateApproval(fixture, comparison.binding);
    const evidence = await acquire(fixture, apiData(fixture, JSON.stringify(approval)));
    const policy = { repetitions: 5, seed: 'release-seed', baselineVersion: '2026.10.2',
      expectedBundles: ['sdlc', 'security-engineering'], allowedApprovalIssuerIds: [1159087],
      models: Object.fromEntries(['claude', 'codex', 'hermes'].map(provider => [provider,
        { subject: `${provider}-subject-20261001`, judge: `${provider}-judge-20261002` }])) };
    expect(() => verifyComparisonApprovalGate({ evidence, reportFiles: [comparison.file], policy })).toThrow(/One report per/);
    expect(() => verifyComparisonApprovalGate({ evidence, reportFiles: [comparison.file, comparison.file, comparison.file], policy })).toThrow(/Exactly one/);
  });
});
