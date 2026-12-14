import { spawnSync } from 'node:child_process';
import { childTempEnv } from '../../../helpers/child-temp-env.mjs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as outputModes from '../../../../src/output-modes/registry.js';
import * as fidelity from '../../../../src/writing/fidelity.js';
import { writingHandler } from '../../../../src/cli/handlers/writing.js';
import { parseWriterProfile } from '../../../../src/writing/writer-profile.js';
import { WriterProfileStore } from '../../../../src/writing/writer-profile-store.js';
import { writingBriefHash } from '../../../../src/writing/writing-brief.js';

const roots: string[] = [];
beforeEach(() => vi.stubEnv('AIWG_DECISION_ENABLED', '0'));
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'writing-cli-')); roots.push(cwd);
  vi.stubEnv('AIWG_CONFIG', path.join(cwd, 'user'));
  vi.stubEnv('AIWG_SESSION_ID', path.basename(cwd));
  vi.stubEnv('AIWG_ARTIFACTS_PATH', path.join(cwd, 'canonical'));
  const profile = parseWriterProfile({ schemaVersion: 1, id: 'author', version: '1.0.0', name: 'Author', provenance: { source: 'author', license: 'author-owned' }, samples: [], preferences: [] });
  await new WriterProfileStore({ cwd }).save(profile, 0);
  const text = 'Hello teh reader. Support is experimental.';
  const at = text.indexOf('Support');
  const brief = { schemaVersion: 1, id: 'brief', operation: 'proofread-only', reader: { task: 'Understand support', audience: 'operators', requirements: [] }, intendedAction: 'Review limitations', exclusions: [],
    inputs: [{ id: 'draft', kind: 'existing-draft', text, sha256: writingBriefHash(text), provenance: { source: 'author', version: '1' }, authorApproved: true }],
    propositions: [{ id: 'support', text: 'Support is experimental.', evidenceStrength: 'experimental', evidence: [{ inputId: 'draft', start: at, end: text.length }], qualifiers: ['experimental'] }], limitations: [], authorClaims: [], sourceInputId: 'draft',
    permissions: { rephrase: false, reorder: false, addContent: false, corrections: [{ id: 'typo', start: 6, end: 9, expected: 'teh', replacement: 'the', reason: 'spelling', authorAuthorized: true }] } };
  const file = path.join(cwd, 'brief.json'); await writeFile(file, JSON.stringify(brief));
  const run = (args: string[], dryRun = false) => writingHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writing', ...args], dryRun });
  return { cwd, text, brief, file, run };
}

describe('writing CLI canonical proofread consumer', () => {
  it('reviews a campaign through the existing flag in readable and JSON formats', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'writing-cross-cli-')); roots.push(cwd);
    const sentence = 'Approve a task once and the agent remembers it.';
    for (const name of ['a', 'b', 'c']) await writeFile(path.join(cwd, `${name}.md`), sentence);
    const run = (args: string[]) => writingHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writing', ...args], dryRun: false });
    const report = await run(['--cross', cwd]);
    expect(report.exitCode).toBe(0);
    expect(report.message).toContain('[cut] repeated-sentence');
    expect(report.message).toContain('a.md:1:1');
    const json = await run(['--cross', '--json', cwd]);
    expect(json.exitCode).toBe(0);
    const results = JSON.parse(json.message!);
    expect(Object.keys(results)).toHaveLength(3);
    expect(results[path.join(cwd, 'a.md')].diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ ruleId: 'repeated-sentence', tier: 'cut', scope: 'cross' })]));
    const findings = results[path.join(cwd, 'a.md')].diagnostics;
    expect(new Set(findings.map((f: { id: string }) => f.id)).size).toBe(findings.length);
    expect((await run(['--cross'])).exitCode).toBe(1);
    expect((await run(['--cross', '--unknown', cwd])).exitCode).toBe(1);
    for (let index = 0; index < 198; index++) await writeFile(path.join(cwd, `overflow-${index}.md`), 'Unique document.');
    expect(await run(['--cross', cwd])).toMatchObject({ exitCode: 1, message: 'Campaign exceeds 200 documents; split it into smaller campaign sets.' });
    expect((await writingHandler.help({ cwd, frameworkRoot: cwd, args: [], rawArgs: [], dryRun: false })).message).toContain('writing --cross');
  });
  it('reports batch scores and optional arcs without gating or changing files', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'writing-sameness-cli-')); roots.push(cwd);
    const source = 'Mira felt happy and safe. A storm left her lost and afraid. She failed and felt sad. A friend brought hope. Mira recovered and won.';
    for (const id of ['a', 'b', 'c']) await writeFile(path.join(cwd, `${id}.md`), source);
    const run = (args: string[]) => writingHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writing', ...args], dryRun: true });
    const result = await run(['--cross', '--arcs', '--json', cwd]);
    expect(result.exitCode).toBe(0);
    const reports = JSON.parse(result.message!);
    expect(Object.keys(reports)).toHaveLength(3);
    expect(reports[path.join(cwd, 'a.md')]).toMatchObject({
      batchSameness: { advisory: true, flagged: true, pairs: 3 },
      documentSameness: { arcTag: { type: 'man-in-a-hole' } },
      arcSummary: { flagged: true, dominantArc: 'man-in-a-hole' },
    });
    expect((await run(['--cross', '--arcs', cwd])).message).toContain('dominant-arc man-in-a-hole');
    expect((await run(['--cross', cwd])).message).not.toContain('narrative arcs');
    expect((await run(['--cross', '--fail-on', 'batch-sameness', cwd])).exitCode).toBe(1);
    for (const id of ['a', 'b', 'c']) expect(await readFile(path.join(cwd, `${id}.md`), 'utf8')).toBe(source);
    expect((await writingHandler.help({ cwd, frameworkRoot: cwd, args: [], rawArgs: [], dryRun: false })).message).toContain('[--arcs]');
  });
  it('applies an authorized correction, writes canonical output/receipt and exports explicitly', async () => {
    const { cwd, text, file, run } = await setup();
    await mkdir(path.join(cwd, 'canonical'));
    const exported = path.join(cwd, 'result.txt');
    const result = await run(['proofread', '--brief', file, '--profile', 'author', '--output', exported]);
    expect(result.exitCode).toBe(0);
    const metadata = JSON.parse(result.message!);
    expect(metadata.canonical.startsWith(path.join(cwd, 'canonical'))).toBe(true);
    expect(metadata.appliedModes).toEqual([]); expect(metadata.modelExecution).toBe('none');
    expect(await readFile(exported, 'utf8')).toBe(text.replace('teh', 'the'));
    expect(await readFile(metadata.canonical, 'utf8')).toBe(await readFile(exported, 'utf8'));
    const receipt = await readFile(metadata.receipt, 'utf8');
    expect(receipt).not.toContain(text); expect(receipt).not.toContain('Hello the reader');
    expect(result.message).not.toContain(text);
    const again = await run(['proofread', '--brief', file, '--profile', 'author', '--output', exported]);
    expect(again.exitCode).toBe(1);
    expect(await readFile(exported, 'utf8')).toBe(text.replace('teh', 'the'));
  });
  it('supports dry run, rejects unauthorized IDs and respects export policy', async () => {
    const { cwd, file, run } = await setup();
    expect((await run(['proofread', '--brief', file, '--profile', 'author'], true)).exitCode).toBe(0);
    await expect(access(path.join(cwd, 'canonical'))).rejects.toThrow();
    expect((await run(['proofread', '--brief', file, '--profile', 'author', '--correction', 'unknown'])).exitCode).toBe(1);
    await writeFile(path.join(cwd, '.aiwg', 'aiwg.config'), JSON.stringify({ version: '1', artifact_outputs: { canonical: 'aiwg', provider_native: 'disabled' } }));
    expect((await run(['proofread', '--brief', file, '--profile', 'author', '--output', path.join(cwd, 'blocked.txt')])).exitCode).toBe(1);
    await expect(access(path.join(cwd, 'blocked.txt'))).rejects.toThrow();
  });
  it('does not export a project-default local presentation without an output path', async () => {
    const { cwd, file, run } = await setup();
    await mkdir(path.join(cwd, 'canonical'));
    await writeFile(path.join(cwd, '.aiwg', 'aiwg.config'), JSON.stringify({ version: '1', artifact_outputs: {
      provider_native: 'project-default', destinations: { 'local-file': { enabled: true, use_when: 'project-default' } },
    } }));
    const result = await run(['proofread', '--brief', file, '--profile', 'author']);
    expect(result.exitCode).toBe(0);
    const metadata = JSON.parse(result.message!);
    expect(await readFile(metadata.canonical, 'utf8')).toContain('Hello the reader.');
    expect(metadata.presentation).toBeUndefined();
    await expect(access(path.join(cwd, 'canonical', 'provenance', 'artifact-outputs.jsonl'))).rejects.toThrow();
  });
});


type FixtureBrief = Awaited<ReturnType<typeof setup>>['brief'];
const invalidBriefs: Array<[string, string, string | undefined, (brief: FixtureBrief) => void]> = [
  ['sha256-mismatch', 'inputs.sha256', 'draft', b => { b.inputs[0].sha256 = '0'.repeat(64); }],
  ['qualifier-not-in-text', 'qualifiers', 'support', b => { b.propositions[0].qualifiers = ['PRIVATE-QUALIFIER']; }],
  ['reader-task-required', 'reader.task', undefined, b => { b.reader.task = ''; }],
  ['intended-action-required', 'intendedAction', undefined, b => { b.intendedAction = ''; }],
  ['propositions-required', 'propositions', undefined, b => { b.propositions = []; }],
  ['duplicate-id', 'inputs', 'draft', b => { b.inputs.push(structuredClone(b.inputs[0])); }],
  ['duplicate-id', 'propositions/limitations/authorClaims', 'support', b => { b.limitations = [structuredClone(b.propositions[0])] as never[]; }],
  ['duplicate-id', 'permissions.corrections', 'typo', b => { b.permissions.corrections.push(structuredClone(b.permissions.corrections[0])); }],
  ['evidence-input-not-found', 'evidence.inputId', 'support', b => { b.propositions[0].evidence[0].inputId = 'missing'; }],
  ['invalid-evidence-span', 'evidence', 'support', b => { b.propositions[0].evidence[0].end = 10000; }],
  ['experimental-qualifier-required', 'qualifiers', 'support', b => { b.propositions[0].qualifiers = []; }],
  ['source-input-not-found', 'sourceInputId', 'missing', b => { b.sourceInputId = 'missing'; }],
  ['existing-draft-required', 'sourceInputId', 'draft', b => { b.inputs[0].kind = 'source'; }],
  ['proofread-permissions', 'permissions', undefined, b => { b.permissions.rephrase = true; }],
  ['continuation-permissions', 'permissions', undefined, b => { b.operation = 'continue-author-text'; }],
  ['correction-source-mismatch', 'permissions.corrections', 'typo', b => { b.permissions.corrections[0].expected = 'PRIVATE-EXPECTED'; }],
  ['schema-invalid_type', 'inputs.0.sha256', undefined, b => { delete (b.inputs[0] as Partial<typeof b.inputs[0]>).sha256; }],
  ['schema-unrecognized_keys', 'brief', undefined, b => { Object.assign(b, { 'PRIVATE-UNKNOWN-KEY': 'PRIVATE-UNKNOWN-VALUE' }); }],
  ['schema-invalid_value', 'permissions.corrections.0.authorAuthorized', undefined, b => { b.permissions.corrections[0].authorAuthorized = false; }],
  ['approved-author-notes-required', 'authorClaims.evidence', 'personal', b => { Object.assign(b, { authorClaims: [{ id: 'personal', kind: 'experience', text: 'PRIVATE-PERSONAL', evidence: [{ inputId: 'draft', start: 0, end: 5 }] }] }); }],
  ['author-claim-not-in-notes', 'authorClaims.text', 'personal', b => { Object.assign(b, { authorClaims: [{ id: 'personal', kind: 'opinion', text: 'PRIVATE-PERSONAL', evidence: [{ inputId: 'draft', start: 0, end: 5 }] }] }); }],
];

function expectPrivate(message: string, source: string) {
  for (const hidden of [source, 'Support is experimental.', 'PRIVATE-', 'teh', 'spelling']) expect(message).not.toContain(hidden);
}

for (const json of [false, true]) describe(`writing validation diagnostics (${json ? 'JSON' : 'text'})`, () => {
  const format = json ? ['--json'] : [];
  it.each(invalidBriefs)('locates %s at %s', async (reason, field, referenceId, mutate) => {
    const { text, brief, file, run, cwd } = await setup();
    mutate(brief); await writeFile(file, JSON.stringify(brief));
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(result.exitCode).toBe(1);
    expectPrivate(result.message!, text);
    if (json) {
      expect(result.rawOutput).toBe(true);
      expect(JSON.parse(result.message!)).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ reason, field, ...(referenceId ? { referenceId } : {}) })]) });
    } else {
      expect(result.rawOutput).not.toBe(true);
      expect(result.message).toContain(reason); expect(result.message).toContain(field);
      if (referenceId) expect(result.message).toContain(`id=${referenceId}`);
    }
    await expect(access(path.join(cwd, 'canonical'))).rejects.toThrow();
  });

  it.each([
    ['unknown-correction-id', ['--correction', 'missing'], 'missing'],
    ['duplicate-correction-id', ['--correction', 'typo', '--correction', 'typo'], 'typo'],
    ['invalid-correction-id', ['--correction', '/outside/PRIVATE-secret'], undefined],
    ['overlapping-corrections', [], 'overlap'],
    ['correction-changes-protected-content', ['--correction', 'protected'], 'protected'],
  ] as const)('names %s without applying corrections', async (reason, selection, id) => {
    const { text, brief, file, run } = await setup();
    if (reason === 'overlapping-corrections') brief.permissions.corrections.push({ ...brief.permissions.corrections[0], id: 'overlap' });
    if (reason === 'correction-changes-protected-content') brief.permissions.corrections.push({ id: 'protected', start: text.indexOf('experimental'), end: text.indexOf('experimental') + 12, expected: 'experimental', replacement: 'PRIVATE-REPLACEMENT', reason: 'PRIVATE-REASON', authorAuthorized: true });
    await writeFile(file, JSON.stringify(brief));
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...selection, ...format]);
    expect(result.exitCode).toBe(1); expect(result.message).toContain(reason);
    if (id) expect(result.message).toContain(id);
    expectPrivate(result.message!, text);
  });

  it.each([
    ['unknown-action', ['PRIVATE-action'], 'action'],
    ['invalid-option', ['proofread', '--PRIVATE-option'], 'options'],
    ['invalid-option', ['proofread', '--brief'], '--brief'],
    ['duplicate-option', ['proofread', '--profile', 'author', '--profile', 'other'], '--profile'],
    ['required-option', ['proofread'], '--brief'],
    ['duplicate-option', ['proofread', '--json', '--json'], '--json'],
    ['required-option', ['proofread', '--brief', 'file.json'], '--profile'],
    ['invalid-profile-id', ['proofread', '--brief', 'file.json', '--profile', '/outside/PRIVATE-profile'], '--profile'],
    ['unknown-channel', ['proofread', '--brief', 'file.json', '--profile', 'author', '--channel', 'PRIVATE-channel'], '--channel'],
  ])('reports option validation %s', async (reason, args, field) => {
    const { run } = await setup();
    const result = await run([...(args as string[]), ...format]);
    expect(result.exitCode).toBe(1); expect(result.message).toContain(reason); expect(result.message).toContain(field);
    expect(result.message).not.toContain('PRIVATE-');
    if (json) expect(JSON.parse(result.message!).valid).toBe(false);
  });

  it('reports multiple failures, without input text or private unknown fields', async () => {
    const { text, brief, file, run } = await setup();
    brief.inputs[0].sha256 = '0'.repeat(64); brief.propositions[0].qualifiers = ['PRIVATE-QUALIFIER'];
    await writeFile(file, JSON.stringify(brief));
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    for (const needle of ['sha256-mismatch', 'draft', 'qualifier-not-in-text', 'support']) expect(result.message).toContain(needle);
    expectPrivate(result.message!, text);
  });

  it('redacts parser errors and external file paths', async () => {
    const { file, run } = await setup();
    await writeFile(file, '{"PRIVATE-BROKEN-JSON"');
    const malformed = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(malformed.message).toContain('invalid-json'); expect(malformed.message).not.toContain('PRIVATE-');
    const missing = await run(['proofread', '--brief', '/outside/PRIVATE-secret.json', '--profile', 'author', ...format]);
    expect(missing.message).toContain('file-not-found'); expect(missing.message).not.toContain('/outside');
  });

  it('names command operation and plan correction checks', async () => {
    const { brief, file, run } = await setup();
    const plan = await run(['plan', '--brief', file, '--profile', 'author', '--correction', 'typo', ...format]);
    expect(plan.message).toContain('correction-requires-proofread');
    brief.operation = 'edit-existing'; await writeFile(file, JSON.stringify(brief));
    const proofread = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(proofread.message).toContain('proofread-operation-required');
  });

  it('names policy denial and an existing export destination', async () => {
    const { cwd, file, run } = await setup();
    const output = path.join(cwd, 'PRIVATE-existing.txt'); await mkdir(path.join(cwd, 'canonical')); await writeFile(output, 'PRIVATE-original');
    const args = ['proofread', '--brief', file, '--profile', 'author', '--output', output, ...format];
    const exists = await run(args);
    expect(exists.message).toContain('destination-exists'); expect(exists.message).toContain('--output');
    expect(exists.message).not.toContain(output); expect(await readFile(output, 'utf8')).toBe('PRIVATE-original');
    await writeFile(path.join(cwd, '.aiwg', 'aiwg.config'), JSON.stringify({ version: '1', artifact_outputs: { provider_native: 'disabled' } }));
    const blocked = await run(args); expect(blocked.message).toContain('local-export-disabled');
  });

  it('names profile, mode-state and external artifact-root failures', async () => {
    const { cwd, file, run } = await setup();
    const args = ['proofread', '--brief', file, '--profile', 'author', ...format];
    expect((await run(args)).message).toContain('artifact-root-unavailable');
    await writeFile(path.join(cwd, '.aiwg', 'output-modes.yaml'), 'version: 2\nmodes: []\n');
    const state = await run(args); expect(state.message).toContain('invalid-mode-state'); expect(state.message).not.toContain(cwd);
    await rm(path.join(cwd, '.aiwg', 'output-modes.yaml'));
    const profileFile = path.join(cwd, '.aiwg', 'writer-profiles', 'author.json');
    const profile = JSON.parse(await readFile(profileFile, 'utf8'));
    profile.samples = [{ id: 'sample', text: 'PRIVATE-SAMPLE', sha256: '0'.repeat(64), approved: true, status: 'active', provenance: { source: 'author', license: 'author-owned' }, rights: { useForVoice: true, shareText: false }, sensitivity: 'private' }];
    await writeFile(profileFile, JSON.stringify(profile));
    const result = await run(args); expect(result.message).toContain('sample-sha256-mismatch'); expect(result.message).toContain('profile.samples.sha256'); expect(result.message).not.toContain('PRIVATE-');
  });

  it('keeps unexpected exceptions redacted and reports the fallback in either format', async () => {
    const { file, run } = await setup();
    vi.spyOn(outputModes, 'resolveOutputModes').mockRejectedValueOnce(new Error('/outside/PRIVATE-secret source text'));
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(result.exitCode).toBe(1); expect(result.message).toContain('Writing operation failed.');
    expect(result.message).not.toContain('PRIVATE-'); expect(result.message).not.toContain('/outside');
    if (json) expect(JSON.parse(result.message!).diagnostics[0].reason).toBe('unexpected-failure');
  });

  it('accepts --json on a successful dry run', async () => {
    const { file, run } = await setup();
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format], true);
    expect(result.exitCode).toBe(0); expect(JSON.parse(result.message!)).toMatchObject({ valid: true, writes: false });
  });

  it('omits recognized credentials used as identifiers', async () => {
    const { brief, file, run } = await setup();
    const credential = 'sk-testSyntheticCredential123456';
    brief.inputs[0].id = credential; brief.inputs[0].sha256 = '0'.repeat(64);
    await writeFile(file, JSON.stringify(brief));
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(result.message).toContain('sha256-mismatch'); expect(result.message).toContain('inputs.sha256');
    expect(result.message).not.toContain(credential);
  });

  it('reports campaign option and evaluation schema/semantic errors', async () => {
    const { cwd, run } = await setup();
    const campaign = await run(['--cross', '--PRIVATE-flag', ...format]);
    expect(campaign.message).toContain('campaign-inputs-required'); expect(campaign.message).not.toContain('PRIVATE-');
    const invalid = path.join(cwd, 'study.json'); await writeFile(invalid, '{}');
    const schema = await run(['evaluate', '--input', invalid, ...format]);
    expect(schema.message).toContain('schema-invalid_type'); expect(schema.message).toContain('evaluation');
    const study = JSON.parse(await readFile('test/fixtures/writing/evaluation-study.v1.json', 'utf8'));
    study.manifest.documents[0].sha256 = '0'.repeat(64);
    await writeFile(invalid, JSON.stringify(study));
    const semantic = await run(['evaluate', '--input', invalid, ...format]);
    expect(semantic.message).toContain('document-integrity-mismatch'); expect(semantic.message).toContain('evaluation.manifest.documents');
    expect(semantic.message).not.toContain(study.manifest.documents[0].text);
  });

  it('keeps the built CLI stdout/stderr redacted and JSON parseable', async () => {
    const { cwd, brief, file } = await setup();
    brief.inputs[0].sha256 = '0'.repeat(64); brief.propositions[0].qualifiers = ['PRIVATE-QUALIFIER'];
    await writeFile(file, JSON.stringify(brief));
    const child = spawnSync(process.execPath, [path.resolve('bin/aiwg.mjs'), 'writing', 'proofread', '--brief', file, '--profile', 'author', ...format], {
      cwd, encoding: 'utf8', timeout: 30000,
      env: { ...childTempEnv(), PATH: process.env.PATH, HOME: cwd, AIWG_CONFIG: path.join(cwd, 'user'),
        AIWG_NO_UPDATE_CHECK: '1', AIWG_DECISION_ENABLED: '0', AIWG_SKIP_ACTIVITY_LOG: '1', AIWG_DISABLE_PROCESS_PROVIDER_DETECTION: '1' },
    });
    expect(child.error).toBeUndefined(); expect(child.status).toBe(1);
    const output = child.stdout + child.stderr;
    expect(output).toContain('sha256-mismatch'); expect(output).toContain('draft');
    expect(output).toContain('qualifier-not-in-text'); expect(output).toContain('support');
    expectPrivate(output, brief.inputs[0].text); expect(output).not.toContain(cwd);
    if (json) { expect(JSON.parse(child.stdout).valid).toBe(false); expect(child.stderr).toBe(''); }
  });

  it('names the fidelity guard and affected source id', async () => {
    const { file, run } = await setup();
    vi.spyOn(fidelity, 'assessWritingFidelity').mockReturnValueOnce({ outcome: 'fail' } as ReturnType<typeof fidelity.assessWritingFidelity>);
    const result = await run(['proofread', '--brief', file, '--profile', 'author', ...format]);
    expect(result.message).toContain('fidelity-rejected'); expect(result.message).toContain('draft');
  });
});
