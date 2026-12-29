// Adversarial public outcomes exercise the driver gates without token access or an account override.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ apis: {} as Record<string, any>, counts: [] as any[], capture: vi.fn(), grants: vi.fn() }));
vi.mock('../../../tools/security/piv/qualification-api.mjs', async original => ({ ...await original<any>(), impl: async (name: string) => {
  if (!state.apis[name]) throw new Error('unexpected implementation owner: ' + name); return state.apis[name];
} }));
vi.mock('../../../tools/security/piv/qualification-native.mjs', () => ({ nativeCapture: state.capture, grants: state.grants }));
import { nativeApproval } from '../../../tools/security/piv/phase-native-approval.mjs';
import { routineSeparation } from '../../../tools/security/piv/phase-routine-separation.mjs';
import { boundaryVectors } from '../../../tools/security/piv/phase-boundary-vectors.mjs';
import { failureCase } from '../../../tools/security/piv/qualification-failure.mjs';
import { wrongPinOnce } from '../../../tools/security/piv/phase-wrong-pin-once.mjs';
import { wireFaults } from '../../../tools/security/piv/phase-wire-faults.mjs';
import { offlineBundle } from '../../../tools/security/piv/phase-offline-bundle.mjs';
import { strictEnrollment } from '../../../tools/security/piv/phase-strict-enrollment.mjs';
import { preflight } from '../../../tools/security/piv/phase-preflight.mjs';
import { pinnedToolchain } from '../../../tools/security/piv/qualification-toolchain.mjs';
import { bootstrap } from '../../../tools/security/piv/qualification-bootstrap.mjs';
import { offlineRoot } from '../../../tools/security/piv/phase-offline-root.mjs';
import { recordQualification } from '../../../tools/security/piv/qualification-record.mjs';
import { hardwareCaseSatisfied } from '../../../src/effects/host-registry/hardware-qualification-policy.js';
let root: string, ctx: any, ledger: any;
const goodCounts = () => ({ approvalLoads: 1, tokenSigns: 1, failures: [] as string[], maxOperationMs: 10 });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'piv-gate-'));
  ledger = { paths: () => ({ root }), now: () => new Date().toISOString() };
  ctx = { options: { workspace: root }, dependencies: {}, staging: root, provider: {}, tools: {},
    report: { counts: { nativeCaptures: 0, pinPrompts: 0, touches: 0, routinePrompts: 0 }, vectors: [], digests: {}, protectedFiles: [], phases: [], unmetCriteria: [] },
    confirm: vi.fn(), counts: vi.fn().mockResolvedValue({ pinPrompts: 1, touches: 1 }), execute: vi.fn() };
  state.apis = { 'effects/host-registry/store.mjs': { readJevRegistry: async () => ({ registry: {} }) },
    'effects/host-registry/hardware-bootstrap.js': { hardwareCandidateActive: () => true }, 'effects/hardware-observation.js': { observeHardware: async (work: () => any) => ({ value: await work(), counts: state.counts.shift() ?? goodCounts() }) } };
  state.counts = []; state.capture.mockReset().mockResolvedValue({ status: 'recorded', prompts: 1 }); state.grants.mockReset();
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
const grant = () => ({ apiVersion: 'authorization-grant.aiwg.io/v3', grantId: 'grant-actual-commit' });
function nativeRows(entries = [{ grant: grant() }]) { state.grants.mockResolvedValueOnce({ ledger, entries: [] }).mockResolvedValueOnce({ ledger, entries }); }
it.each(['status', 'prompts', 'missing-grant', 'extra-grant', 'version', 'loads', 'signs', 'pin', 'touch'])(
  'native approval refuses invalid %s while reporting actual commits', async mode => {
    const entries = mode === 'missing-grant' ? [] : mode === 'extra-grant' ? [{ grant: grant() }, { grant: { ...grant(), grantId: 'grant-second' } }] : [{ grant: grant() }];
    if (mode === 'version') entries[0].grant.apiVersion = 'authorization-grant.aiwg.io/v2'; nativeRows(entries);
    if (mode === 'status') state.capture.mockResolvedValue({ status: 'not-recorded', prompts: 1 });
    if (mode === 'prompts') state.capture.mockResolvedValue({ status: 'recorded', prompts: 2 });
    const counts = goodCounts(); if (mode === 'loads') counts.approvalLoads = 0; if (mode === 'signs') counts.tokenSigns = 2; state.counts.push(counts);
    if (mode === 'pin' || mode === 'touch') ctx.counts.mockResolvedValue({ pinPrompts: mode === 'pin' ? 0 : 1, touches: mode === 'touch' ? 2 : 1 });
    const result = await nativeApproval(ctx); expect(result.status).toBe('failed'); expect(result.newGrants).toBe(entries.length);
    expect(result.committedGrantIds).toEqual(entries.map(e => e.grant.grantId));
  });
it('native approval passes only one v3 proof and retains real counters', async () => {
  nativeRows(); expect((await nativeApproval(ctx)).status).toBe('passed'); expect(ctx.report.counts.nativeCaptures).toBe(1); expect(ctx.measuredMaxMs).toBe(10);
});
function failureRows(entries: any[] = []) {
  state.grants.mockResolvedValueOnce({ ledger, entries: [] }).mockResolvedValueOnce({ ledger, entries });
  state.capture.mockResolvedValue({ status: 'not-recorded', prompts: 1 }); ctx.counts.mockResolvedValue({ pinPrompts: 1, touches: 0 });
  state.counts.push({ ...goodCounts(), failures: ['CANCELLED'] });
}
it.each(['status', 'prompts', 'signs', 'error', 'pin', 'touch', 'grant', 'bytes'])(
  'safe-failure gate refuses %s and identifies unexpected grants', async mode => {
    failureRows(mode === 'grant' ? [{ grant: grant() }] : []);
    if (mode === 'status') state.capture.mockResolvedValue({ status: 'recorded', prompts: 1 });
    if (mode === 'prompts') state.capture.mockResolvedValue({ status: 'not-recorded', prompts: 0 });
    if (mode === 'signs') state.counts[0].tokenSigns = 0;
    if (mode === 'error') state.counts[0].failures = ['DEVICE_MISSING'];
    if (mode === 'pin' || mode === 'touch') ctx.counts.mockResolvedValue({ pinPrompts: mode === 'pin' ? 0 : 1, touches: mode === 'touch' ? 1 : 0 });
    if (mode === 'bytes') state.capture.mockImplementation(async () => { writeFileSync(join(root, 'new-pending'), 'public'); return { status: 'not-recorded', prompts: 1 }; });
    expect((await failureCase(ctx, 'cancel', 'CANCELLED', 'public instructions')).status).toBe('failed');
    if (mode === 'grant') expect(ctx.report.counts.nativeCaptures).toBe(1);
  });
it('safe-failure gate accepts the expected code and zero byte/grant changes', async () => {
  failureRows(); const result = await failureCase(ctx, 'cancel', 'CANCELLED', 'instructions'); expect(result).toMatchObject({ status: 'passed', newGrants: 0 });
});
function routineApis() {
  state.apis['effects/host.js'] = { effectSession: async () => ({}), openLedger: () => ledger, signerProvider: () => ({ load: async () => ({ dispose: vi.fn() }) }) };
  state.apis['effects/ledger.js'] = { recordIntent: async () => ({ effectId: 'effect' }), reconcileEffect: async () => ({ result: { exitCode: 0 }, completed: {} }) };
  state.apis['effects/checkpoint.js'] = { writeCheckpoint: vi.fn() }; state.apis['effects/keys.js'] = { signVerifiedBytes: vi.fn() };
  state.apis['effects/verifiers/registry.js'] = { createVerifierRegistry: vi.fn() }; state.apis['effects/verifiers/file.js'] = { fileDigestVerifier: vi.fn() };
}
it.each(['load', 'sign', 'audit'] as const)('routine operations refuse approval activity or audit failure: %s', async mode => {
  routineApis(); state.counts.push({ ...goodCounts(), approvalLoads: mode === 'load' ? 1 : 0, tokenSigns: mode === 'sign' ? 1 : 0 });
  if (mode === 'audit') state.apis['effects/ledger.js'].reconcileEffect = async () => ({ result: { exitCode: 4 }, completed: null });
  await expect(routineSeparation(ctx)).rejects.toThrow(mode === 'audit' ? 'PIV_ROUTINE_AUDIT_FAILED' : 'PIV_ROUTINE_APPROVAL_ACTIVITY');
});
it('routine audit, checkpoint and qualification use zero approval loads/signs', async () => {
  routineApis(); state.counts.push({ ...goodCounts(), approvalLoads: 0, tokenSigns: 0 }); expect((await routineSeparation(ctx)).status).toBe('passed');
  expect(state.apis['effects/checkpoint.js'].writeCheckpoint).toHaveBeenCalled(); expect(state.apis['effects/keys.js'].signVerifiedBytes).toHaveBeenCalled();
});
it.each(['not-opted', 'missing-counter', 'two-retries', 'metadata-error', 'inconsistent-counter', 'remaining-total', 'one-attempt'])('wrong-PIN guard %s', async mode => {
  if (mode !== 'not-opted') ctx.options['test-wrong-pin-once'] = true;
  ctx.execute.mockReturnValue({ status: mode === 'metadata-error' ? 1 : 0, stdout: mode === 'missing-counter' ? 'unknown' : mode === 'remaining-total' ? 'PIN tries remaining: 3/3\n' : mode === 'inconsistent-counter' ? 'PIN tries remaining: 4/3\n' : `PIN tries remaining: ${mode === 'two-retries' ? 2 : 3}\n` });
  if (mode === 'not-opted') { expect((await wrongPinOnce(ctx)).status).toBe('not-run'); expect(ctx.execute).not.toHaveBeenCalled(); }
  else if (['one-attempt', 'remaining-total'].includes(mode)) { failureRows(); state.counts[0].failures = ['PIN_INVALID']; expect((await wrongPinOnce(ctx)).status).toBe('passed'); expect(state.capture).toHaveBeenCalledOnce(); }
  else await expect(wrongPinOnce(ctx)).rejects.toThrow('PIV_RETRY_BUDGET_UNAVAILABLE');
});
it.each(['sign', 'pin', 'touch', 'oversize-success', 'oversize-sign', 'oversize-error'])('boundary guard rejects %s', async mode => {
  state.apis['effects/process-signer.js'] = { processSignerProvider: () => ({ load: async () => ({ sign: async () => { if (mode !== 'oversize-success') throw new Error('oversize'); }, dispose: vi.fn() }) }) };
  state.apis['effects/keys.js'] = { signVerifiedBytes: vi.fn() };
  state.counts.push({ ...goodCounts(), tokenSigns: mode === 'sign' ? 0 : 1 }, { ...goodCounts(), tokenSigns: mode === 'oversize-sign' ? 1 : 0, failures: mode === 'oversize-error' ? [] : ['MESSAGE_TOO_LARGE'] });
  if (mode === 'pin' || mode === 'touch') ctx.counts.mockResolvedValue({ pinPrompts: mode === 'pin' ? 0 : 1, touches: mode === 'touch' ? 0 : 1 });
  await expect(boundaryVectors(ctx)).rejects.toThrow(/^PIV_/);
});
it.each(['bytes', 'key', 'wire', 'new-grant'])('software wire fault guard rejects %s', async mode => {
  ctx.bundle = { inclusion: { segments: [{ lines: [{}] }] } }; ctx.root = { signed: { identities: [] } }; ctx.bundlePolicy = {};
  let calls = 0; state.apis['effects/authorization-bundle-verifier.js'] = { verifyAuthorizationBundle: () => ({ exitCode: ++calls === (mode === 'bytes' ? 1 : mode === 'key' ? 2 : 0) ? 0 : 26 }) };
  state.apis['effects/process-signer-wire.js'] = { parseSignerLine: () => { if (mode !== 'wire') throw new Error('malformed'); } };
  state.grants.mockResolvedValueOnce({ entries: [] }).mockResolvedValueOnce({ entries: mode === 'new-grant' ? [{ grant: grant() }] : [] });
  await expect(wireFaults(ctx)).rejects.toThrow(/^PIV_/);
});
it('offline bundle refuses an invalid public verification', async () => {
  state.grants.mockResolvedValue({ ledger }); state.apis['effects/checkpoint.js'] = { writeCheckpoint: vi.fn() };
  state.apis['effects/authorization-bundle.js'] = { exportAuthorizationBundle: async () => ({}) }; state.apis['effects/authorization-bundle-verifier.js'] = { verifyAuthorizationBundle: () => ({ exitCode: 26 }) };
  state.apis['roles/compile.js'] = { compileAccessRole: () => ({ digest: 'sha256:public' }) }; ctx.grant = grant();
  await expect(offlineBundle(ctx)).rejects.toThrow('PIV_OFFLINE_V3_VERIFICATION_FAILED');
});
it.each(['policy', 'floor'])('strict enrollment checks installed %s', async mode => {
  state.apis['effects/host-registry/hardware-qualification.js'] = { hardwareResourcesDigest: () => 'same' };
  state.apis['effects/host-registry/transit-qualification.js'] = { transitResourcesDigest: () => 'same' };
  state.apis['effects/host-registry/enrollment.js'] = { prepareEnrollment: async () => ({ view: { registry: { providers: [] } }, registry: { providers: [] }, recheck: vi.fn() }) };
  state.apis['effects/host-registry/arguments.js'] = { parseRegistryArgs: (v: any) => v };
  state.apis['effects/host-registry/authorize.js'] = { authorizeOperation: vi.fn() };
  state.apis['effects/host-registry/store.mjs'] = { readJevRegistry: async () => ({ digest: 'sha256:public', registry: { projects: [{ workspace: { path: root }, approvalPolicy: mode === 'policy' ? 'legacy-bound' : 'strict-independent', formatFloors: [{ minimumGrantVersion: mode === 'floor' ? 2 : 3 }] }] } }) };
  await expect(strictEnrollment(ctx)).rejects.toThrow('PIV_STRICT_FLOORS_MISSING');
});
it.each(['failed', 'blocked', 'not-run'])('record publication refuses required %s', async status => {
  for (const name of ['files.mjs', 'store.mjs', 'operation.js', 'hardware-qualification.js', 'schema.mjs']) state.apis['effects/host-registry/' + name] = {};
  state.apis['effects/host-registry/hardware-qualification-policy.js'] = { hardwareCaseSatisfied };
  state.apis['effects/host-registry/hardware-qualification.js'] = { HARDWARE_QUALIFICATION_OUTCOMES: ['native-approval'] };
  ctx.report.phases = [{ id: 'native-approval', status, reason: 'missing' }];
  await expect(recordQualification(ctx)).rejects.toThrow('PIV_REQUIRED_CASES_INCOMPLETE'); expect(ctx.confirm).not.toHaveBeenCalled();
});
it.each(['failed', 'blocked', 'not-run', 'wrong-reason', 'bad-exit'])('optional policy never hides %s required work', mode => {
  const phase = mode === 'wrong-reason' ? { id: 'wrong-pin-once', status: 'not-run', reason: 'not tested' }
    : mode === 'bad-exit' ? { id: 'native-approval', status: 'passed', exitCode: 1 } : { id: 'native-approval', status: mode, reason: 'OPERATOR_DID_NOT_OPT_IN' };
  expect(hardwareCaseSatisfied(phase)).toBe(false);
});
it('optional non-run must use the exact declared reason; passed must have exit zero', () => {
  expect(hardwareCaseSatisfied({ id: 'wrong-pin-once', status: 'not-run', reason: 'OPERATOR_DID_NOT_OPT_IN' })).toBe(true);
  expect(hardwareCaseSatisfied({ id: 'native-approval', status: 'passed', exitCode: 0 })).toBe(true);
});

it.each(['missing', 'duplicate', 'unmet', 'budget-zero', 'budget-exceeded', 'budget-unknown'])('record guard rejects %s before operator acceptance', async mode => {
  for (const name of ['files.mjs', 'store.mjs', 'operation.js', 'schema.mjs']) state.apis['effects/host-registry/' + name] = {};
  state.apis['effects/host-registry/hardware-qualification.js'] = { HARDWARE_QUALIFICATION_OUTCOMES: ['native-approval'] };
  state.apis['effects/host-registry/hardware-qualification-policy.js'] = { hardwareCaseSatisfied };
  ctx.report.phases = [{ id: 'native-approval', status: 'passed', exitCode: 0 }]; ctx.measuredMaxMs = 10;
  if (mode === 'missing') ctx.report.phases = []; if (mode === 'duplicate') ctx.report.phases.push(ctx.report.phases[0]);
  if (mode === 'unmet') ctx.report.unmetCriteria = ['cancel'];
  if (mode === 'budget-zero') ctx.measuredMaxMs = 0; if (mode === 'budget-exceeded') ctx.measuredMaxMs = 90001; if (mode === 'budget-unknown') ctx.measuredMaxMs = undefined;
  await expect(recordQualification(ctx)).rejects.toThrow(/^PIV_/); expect(ctx.confirm).not.toHaveBeenCalled();
});

it.each(['missing', 'no-pair', 'many-pairs', 'tool-drift', 'good'])('pinned public toolchain guard %s', async mode => {
  const tool = { id: 'python', path: '/pinned/python' }, module = { id: 'module', path: '/pinned/libykcs11.so' };
  state.apis['effects/host-registry/store.mjs'] = { readJevRegistry: async () => mode === 'missing' ? null : { registry: { tools: [tool, module] } } };
  state.apis['effects/hardware-terminal.js'] = { hardwareHelperArgs: (t: any, m: any) => {
    if (mode === 'no-pair' || mode !== 'many-pairs' && (t !== tool || m !== module)) throw new Error('no pair');
    return ['-I', '-B', '-S', '/pinned/piv-signer.py', m.path, '/pinned/ykman'];
  } };
  state.apis['effects/process-signer-tool.js'] = { assertProcessSignerTool: () => { if (mode === 'tool-drift') throw new Error('DIGEST_CHANGED'); } };
  if (mode === 'good') expect(await pinnedToolchain(ctx)).toEqual({ python: tool.path, helper: '/pinned/piv-signer.py', module: module.path, ykman: '/pinned/ykman' });
  else await expect(pinnedToolchain(ctx)).rejects.toThrow(mode === 'missing' ? 'PIV_ADOPTION_REQUIRED' : mode === 'tool-drift' ? 'DIGEST_CHANGED' : 'PIV_PINNED_TOOL_PAIR_REQUIRED');
});
it.each(['missing', 'no-pair', 'many-pairs', 'no-project', 'accepted', 'strict', 'wrong-project', 'duplicate'])('bootstrap gate refuses %s before provisional publication', async mode => {
  const tool = { id: 'python', path: '/pinned/python', version: '1', digest: 'public' }, module = { id: 'module', path: '/pinned/module', version: '1', digest: 'public' };
  ctx.bootstrapProjectId = mode === 'wrong-project' ? 'project-other' : 'project-unit';
  const project = { id: 'project-unit', routine: {}, approvals: [], retiredApprovals: [], workspace: { path: root }, acceptedRoot: mode === 'accepted' ? {} : null, approvalPolicy: mode === 'strict' ? 'strict-independent' : 'legacy-bound' };
  const registry = { tools: [tool, module], projects: mode === 'no-project' ? [] : [project], providers: mode === 'duplicate' ? [{ id: 'piv-unit' }] : [] };
  ctx.options['evidence-dir'] = root; ctx.modulePath = module.path; ctx.measured = { publicKey: 'public' }; ctx.report.environment = {};
  state.apis['effects/host-registry/store.mjs'] = { readJevRegistry: async () => mode === 'missing' ? null : { registry } };
  state.apis['effects/hardware-terminal.js'] = { hardwareHelperArgs: (t: any) => { if (mode === 'no-pair' || mode !== 'many-pairs' && t !== tool) throw new Error('no pair'); return []; } };
  const scope = vi.fn(); state.apis['effects/host-registry/hardware-bootstrap.js'] = { withHardwareCandidate: scope };
  await expect(bootstrap(ctx, vi.fn())).rejects.toThrow(/^PIV_/); expect(scope).not.toHaveBeenCalled();
});
it.each(['export', 'key', 'author', 'routine-missing', 'routine-hardware', 'routine-same', 'install'])('offline root rejects failed %s', async mode => {
  const pair = generateKeyPairSync(mode === 'key' ? 'ed25519' : 'ec', mode === 'key' ? undefined : { namedCurve: 'prime256v1' } as any);
  ctx.options['root-slot'] = '9a'; ctx.project = { project: 'fixture', routine: { custom: { providerRef: 'routine' } } }; ctx.provider = { id: 'piv', publicSpkiDer: 'approval' };
  ctx.execute.mockImplementation((_p: string, args: string[]) => { writeFileSync(args.at(-1)!, pair.publicKey.export({ type: 'spki', format: 'pem' })); return { status: mode === 'export' ? 1 : 0 }; });
  state.apis['security/trust-authoring-edits.js'] = { initTrustDraft: () => ({ signed: { identities: [] } }) };
  state.apis['security/trust-authoring.js'] = { parseDraft: vi.fn(), publicIdentity: () => ({}) };
  state.apis['cli/handlers/trust-authoring.js'] = { trustAuthoringCommand: async ({ args }: any) => {
    if (args.includes('export-signing-bytes')) writeFileSync(join(root, 'root-body.bin'), 'public canonical body');
    if (args.includes('attach-signature')) writeFileSync(join(root, 'root.json'), '{}');
    return { exitCode: mode === 'author' ? 2 : 0, message: '{}' };
  } };
  const routine = { id: 'routine', kind: mode === 'routine-hardware' ? 'hardware' : 'file', publicSpkiDer: mode === 'routine-same' ? 'approval' : 'routine' };
  state.apis['effects/host-registry/store.mjs'] = { readJevRegistry: async () => ({ registry: { providers: mode === 'routine-missing' ? [] : [routine] } }) };
  state.apis['security/trust-paired-installer.js'] = { prepareTrustInstall: async () => ({ view: { registry: { providers: [] } }, registry: { providers: [] }, recheck: vi.fn() }) };
  state.apis['effects/host-registry/hardware-qualification.js'] = { hardwareResourcesDigest: () => 'same' };
  state.apis['effects/host-registry/transit-qualification.js'] = { transitResourcesDigest: () => 'same' };
  state.apis['effects/host-registry/arguments.js'] = { parseRegistryArgs: (v: any) => v };
  state.apis['effects/host-registry/authorize.js'] = { authorizeOperation: async () => ({ exitCode: 2 }) };
  const reason = mode === 'export' ? 'PIV_ROOT_PUBLIC_EXPORT_REFUSED' : mode === 'key' ? 'PIV_ROOT_P256_REQUIRED' : mode === 'author' ? 'PIV_ROOT_AUTHORING_REFUSED' : mode === 'install' ? 'PIV_ROOT_INSTALL_REFUSED' : 'PIV_DISTINCT_ROUTINE_REQUIRED';
  await expect(offlineRoot(ctx)).rejects.toThrow(reason);
});

it.each(['device', 'firmware', 'model', 'slot-read', 'algorithm', 'pin', 'touch', 'module', 'probe', 'descriptor', 'descriptor-pin', 'descriptor-touch', 'spki-x25519', 'spki-padding', 'spki'])('public preflight blocks %s without signing', async mode => {
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  ctx.options['device-serial'] = '12345678'; ctx.options['root-slot'] = '9a'; ctx.options['approval-slot'] = '9c';
  ctx.dependencies = { account: () => ({}), module: () => mode === 'module' ? undefined : '/fake/libykcs11.so' };
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const otherKey = mode === 'spki-x25519' ? generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64') : mode === 'spki-padding' ? publicKey.slice(0, -2) + alphabet[alphabet.indexOf(publicKey.at(-2)!) ^ 1] + '=' : publicKey;
  ctx.execute = vi.fn((_p: string, args: string[]) => {
    if (args.includes('--probe')) expect(args.slice(0, 3)).toEqual(['-I', '-B', '-S']);
    if (args.includes('--probe')) return { status: mode === 'probe' ? 1 : 0, stdout: JSON.stringify({ algorithm: mode === 'descriptor' ? 'ec' : 'ed25519', pinPolicy: mode === 'descriptor-pin' ? 'once' : 'always', touchPolicy: mode === 'descriptor-touch' ? 'never' : 'always', publicKey: mode === 'spki' ? 'A'.repeat(59) + '=' : otherKey }) };
    if (args.includes('keys')) return { status: mode === 'slot-read' ? 1 : 0, stdout: `Algorithm: ${mode === 'algorithm' ? 'RSA2048' : args.at(-1) === '9a' ? 'ECCP256' : 'ED25519'}\nPIN required for use:   ${mode === 'pin' ? 'ONCE' : 'ALWAYS'}\nTouch required for use: ${mode === 'touch' ? 'NEVER' : 'ALWAYS'}\n` };
    return { status: mode === 'device' ? 1 : 0, stdout: `Device type: ${mode === 'model' ? 'other' : 'YubiKey 5 NFC'}\nFirmware version: ${mode === 'firmware' ? 'unknown' : '5.7.1'}\n` };
  });
  if (mode === 'spki') await expect(preflight(ctx)).rejects.toThrow();
  else expect((await preflight(ctx)).status).toBe('blocked');
  expect(ctx.execute.mock.calls.flat(2).join(' ')).not.toMatch(/verify-pin|sign$/);
});

it('failure snapshots refuse symlinks rather than following a mutable protected preimage', async () => {
  failureRows(); writeFileSync(join(root, 'public-file'), 'public'); symlinkSync('public-file', join(root, 'alias'));
  await expect(failureCase(ctx, 'cancel', 'CANCELLED', 'instructions')).rejects.toThrow('PIV_PROTECTED_SYMLINK');
});

it.each(['expired', 'authority-changed'])('boundary rechecks %s after the human prompt before dispatch', async mode => {
  const load = vi.fn();
  state.apis['effects/process-signer.js'] = { processSignerProvider: () => ({ load }) };
  state.apis['effects/keys.js'] = { signVerifiedBytes: vi.fn() };
  state.apis['effects/host-registry/hardware-bootstrap.js'] = { hardwareCandidateActive: () => {
    if (mode === 'expired') throw new Error('HARDWARE_BOOTSTRAP_CHANGED'); return false;
  } };
  await expect(boundaryVectors(ctx)).rejects.toThrow(mode === 'expired' ? 'HARDWARE_BOOTSTRAP_CHANGED' : 'PIV_CANDIDATE_AUTHORITY_REQUIRED');
  expect(ctx.confirm).toHaveBeenCalledOnce(); expect(load).not.toHaveBeenCalled();
});
