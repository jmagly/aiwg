// Exercises deterministic, fail-closed plans without consuming authorization or repairing a ledger.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, lstat, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { adoptionPlanSummary, authorizationAdoptionPlan, type AdoptionPlanOptions } from '../../../src/policy/authorization-adoption-plan.js';
import { AdoptionInputs } from '../../../src/policy/authorization-adoption-inputs.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { authorizationGrantQuestion, authorizationGrantSummary, prepareAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { hitlDigest } from '../../../src/policy/hitl.js';
import { isEffectSchemaValid } from '../../../src/effects/schema.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { REPO_ACCESS_MANIFEST_PATHS } from '../../../src/policy/repo-access.js';
let root: string, project: string, home: string;
const at = '2026-12-13T12:00:00.000Z', expiry = '2026-12-13T13:00:00.000Z';
const opts: AdoptionPlanOptions = { now: () => at };
const explicit = { ...opts, actor: 'operator', environment: 'local', expiresAt: expiry, resources: ['README.md'] };
const configPath = () => join(project, '.aiwg/aiwg.config');
async function config(extra = {}) { await writeFile(configPath(), JSON.stringify({ ...emptyConfig(), ...extra })); }
async function evidence(mutate: (g: any) => void = () => {}, name = 'evidence.json') {
  const g = grantFixture();
  g.scope = { categories: ['repo.read'], targets: ['repo:example/repo', `workspace:${project}`], environments: ['local'], resources: ['README.md'], verbs: ['read'] };
  g.constraints.conditions = []; g.createdAt = '2026-12-13T11:00:00.000Z'; g.expiresAt = expiry;
  g.policyVersion = (await authorizationAdoptionPlan(project, opts)).policyDigest;
  mutate(g);
  const file = join(root, name); await writeFile(file, JSON.stringify(g)); return file;
}
function policy(extra = {}) { return { version: '1', enabled: true, reviewedAt: at, maxAgeSeconds: 3600,
  expiresAt: expiry, profiles: {}, deny: [], requireReview: [], ...extra }; }
function auth(hitl?: any, more = {}) { return { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], ...(hitl ? { hitl } : {}), ...more }; }
const workspace = { workspace: { name: 'example', root: '.' }, repos: [{ name: 'example/repo', path: '.', allowed: ['read', 'write', 'push', 'issue-comment', 'service-action', 'destructive'] }] };
async function manifest(path: string, extra: any = {}) {
  const file = join(project, path); await mkdir(resolve(file, '..'), { recursive: true });
  await writeFile(file, JSON.stringify({ version: '1', defaultPolicy: 'deny', repos: [{ name: 'example/repo', path: '.', actions: ['read'], ...extra }] })); return file;
}
async function snapshot(dir: string): Promise<any[]> {
  const rows: any[] = [];
  const walk = async (file: string) => {
    const s = await lstat(file); rows.push([file, s.mode, s.size, s.mtimeMs, s.isFile() ? createHash('sha256').update(await readFile(file)).digest('hex') : null]);
    if (s.isDirectory()) for (const name of (await readdir(file)).sort()) await walk(join(file, name));
  };
  await walk(dir); return rows;
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aiwg-adoption-')); project = join(root, 'project'); home = join(root, 'home');
  await mkdir(join(project, '.aiwg'), { recursive: true }); await mkdir(join(home, '.config'), { recursive: true });
  for (const key of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR']) vi.stubEnv(key, '');
  vi.stubEnv('HOME', home); vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config')); vi.stubEnv('XDG_STATE_HOME', join(home, 'state'));
  await config();
});
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
describe('authorization adoption plan', () => {
  it('rejects an expiry that is not in the future', async () => {
    for (const expiresAt of [at, '2020-01-01T00:00:00Z', 'not-a-date']) {
      await expect(authorizationAdoptionPlan(project, { ...explicit, expiresAt })).rejects.toThrow('--expires-at must be a future date');
    }
  });
  it('summarizes kept denials and ready approvals, and never echoes unrecognized actions', async () => {
    await config({ workspace: { name: 'example', root: '.' }, repos: [{ name: 'example/repo', path: '.', allowed: ['read', 'push'] }] });
    const plan = await authorizationAdoptionPlan(project, explicit);
    const text = adoptionPlanSummary(plan);
    expect(text).toContain('Nothing was changed and no permission was granted.');
    expect(text).toContain('Old permission "push" is never proposed; it stays behind review.');
    expect(text).toContain(`scope digest: ${plan.proposals[0].digest}`);
    expect(adoptionPlanSummary(await authorizationAdoptionPlan(project, opts))).toContain('add --actor, --environment, --expires-at, --resource');
    await config();
    await manifest('.aiwg/security/repo-access.manifest.yaml', { actions: ['CANARY_ACTION'] });
    const unknown = await authorizationAdoptionPlan(project, opts);
    expect(adoptionPlanSummary(unknown)).toContain('(unrecognized)');
    expect(JSON.stringify(unknown)).not.toContain('CANARY_ACTION');
  });
  it('handles a clean project with default deny, no evidence discovery and no grants', async () => {
    const plan = await authorizationAdoptionPlan(project, opts);
    expect(plan).toMatchObject({ evidenceSelected: 0, granted: false, grants: [], proposals: [] });
    expect(plan.evidenceDiscovery).toContain('never discovered');
    expect(plan.inputs.filter(i => i.kind === 'legacy-manifest')).toHaveLength(2);
    expect(plan.inputs.find(i => i.path === configPath())).toMatchObject({ status: 'read', sha256: `sha256:${createHash('sha256').update(await readFile(configPath())).digest('hex')}` });
    expect(isEffectSchemaValid('authorizationAdoptionPlan', plan)).toBe(true);
  });
  it('supports an uninitialized directory and already normalized configuration', async () => {
    await rm(configPath()); expect((await authorizationAdoptionPlan(project, opts)).proposals).toEqual([]);
    await config({ authorization: auth() });
    expect((await authorizationAdoptionPlan(project, opts)).configuration.wouldConvert).toEqual([]);
    await config({ ...workspace, authorization: auth() });
    const normalized = await authorizationAdoptionPlan(project, explicit);
    expect(normalized.proposals).toEqual([]);
    expect(normalized.findings.some(f => f.reason.includes('replace these old repository permissions'))).toBe(true);
  });
  it('keeps missing legacy actor, environment, expiry and file scope as pending input', async () => {
    await config(workspace); const plan = await authorizationAdoptionPlan(project, opts);
    expect(plan.proposals).toHaveLength(1);
    expect(plan.proposals[0]).toMatchObject({ status: 'needs-input', needsInput: ['actor', 'environment', 'expiresAt', 'resources'] });
    expect(plan.proposals[0]).not.toHaveProperty('digest'); expect(plan.proposals[0]).not.toHaveProperty('request');
    expect(plan.preserved.some(p => p.field.includes('actions'))).toBe(true);
    expect(plan.findings.some(p => p.reason.includes('"write" has no exact match'))).toBe(true);
    expect(plan.configuration.nativeApproval).toBe(false); expect(plan.configuration.wouldConvert).toContain('repo.read');
  });
  it('creates only an exact read scope after explicit missing inputs, always requiring reapproval', async () => {
    await config(workspace); const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.proposals).toHaveLength(1); expect(plan.proposals[0]).toMatchObject({ status: 'requires-reapproval', needsInput: [], maxUses: 1 });
    expect(plan.proposals[0].request!.arguments).toMatchObject({ categories: ['repo.read'], resources: ['README.md'], environments: ['local'], expiresAt: expiry });
  });
  it.each(REPO_ACCESS_MANIFEST_PATHS)('inspects and proposes bounded legacy manifest %s', async path => {
    const file = await manifest(path); const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.inputs.find(i => i.path === file)?.status).toBe('read'); expect(plan.proposals).toHaveLength(1);
    expect(plan.configuration.wouldConvert).toContain('repo.read');
  });
  it('retains both manifests and denied actions even when config.repos takes precedence', async () => {
    await config(workspace);
    for (const path of REPO_ACCESS_MANIFEST_PATHS) await manifest(path, { denied: ['read'] });
    const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.proposals).toEqual([]);
    expect(plan.preserved.filter(p => p.field.includes('.denied'))).toHaveLength(2);
    expect(plan.findings.filter(f => f.reason.includes('More than one source'))).toHaveLength(2);
  });
  it('removes candidate overlap with an explicit RBAC deny and preserves delivery controls', async () => {
    await config({ ...workspace, authorization: auth(undefined, { permissions: { deny: { effect: 'deny', actions: ['read'], resource_types: ['repo'] } } }),
      delivery: { ...emptyConfig().delivery, signing: { enforce: 'commits', key: 'synthetic-public-key-id' } } });
    const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.proposals).toEqual([]);
    const file = await evidence();
    expect((await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] })).proposals).toEqual([]);
    for (const field of ['delivery.mode', 'delivery.require_ci_green', 'delivery.force_push_policy', 'delivery.signing']) expect(plan.preserved.some(p => p.field === field)).toBe(true);
  });
  it.each(['deny', 'requireReview'])('subtracts only overlapping HITL %s resources', async field => {
    await config({ authorization: auth(policy({ [field]: [{ resources: ['private/**'] }] })) });
    const file = await evidence(g => { g.scope.resources = ['private/file.md', 'README.md']; });
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals[0].scope!.resources).toEqual(['README.md']);
    expect(plan.preserved.some(p => p.field.endsWith(field + '[0]'))).toBe(true);
  });
  it('preserves HITL tiers and blocks stale or disabled governing policy', async () => {
    await config({ authorization: auth(policy({ enabled: false })) });
    const file = await evidence(); const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toEqual([]); expect(plan.findings.some(f => f.kind === 'stale')).toBe(true);
  });
  it('preserves configured administrative ceilings', async () => {
    const { adminPolicy } = await import('../../helpers/admin-adoption.js');
    await config({ authorization: auth(adminPolicy()) });
    const plan = await authorizationAdoptionPlan(project, opts);
    expect(plan.preserved.some(p => p.field === 'authorization.hitl.tiers')).toBe(true);
  });
  it('accepts current exact grant evidence only for new native reapproval', async () => {
    const file = await evidence(); const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toHaveLength(1); expect(plan.grants).toEqual([]); expect(plan.granted).toBe(false);
  });
  it.each(['expired', 'revoked', 'digest-mismatch', 'future', 'wildcard', 'ambiguous', 'unknown-field'])('never proposes %s evidence', async mode => {
    const file = await evidence(g => {
      if (mode === 'expired') g.expiresAt = at;
      if (mode === 'revoked') g.revocation = { state: 'revoked', revokedAt: at, decisionEventId: hitlDigest(null) };
      if (mode === 'digest-mismatch') g.policyVersion = hitlDigest('changed');
      if (mode === 'future') { g.createdAt = expiry; g.expiresAt = '2026-12-13T14:00:00.000Z'; }
      if (mode === 'wildcard') g.scope.resources = ['docs/**'];
      if (mode === 'ambiguous') delete g.createdAt;
      if (mode === 'unknown-field') g.injected = 'NEVER_PRINT_THIS';
    });
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toEqual([]); expect(plan.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(plan)).not.toContain('NEVER_PRINT_THIS');
  });
  it.each(['.aiwg/aiwg.config', 'AGENTS.md', 'rules/review.md', '.env', '.ssh/id_ed25519', '.aiwg-location'])('keeps protected resource %s behind review', async resource => {
    const file = await evidence(g => { g.scope.categories = ['repo.edit']; g.scope.verbs = ['edit']; g.scope.resources = [resource]; });
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toEqual([]); expect(plan.preserved.some(p => p.source === file)).toBe(true);
  });
  it('lists unsupported evidence without printing its contents', async () => {
    const file = join(root, 'unsupported.json'); await writeFile(file, JSON.stringify({ password: 'SECRET_CANARY', signature: 'SIGNATURE_CANARY' }));
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.inputs.find(i => i.path === file)?.status).toBe('unsupported');
    expect(JSON.stringify(plan)).not.toMatch(/SECRET_CANARY|SIGNATURE_CANARY/);
  });
  it.each(['symlink', 'directory', 'duplicate', 'hardlink', 'glob', 'large'])('rejects %s evidence', async mode => {
    const file = await evidence(); let files = [file];
    if (mode === 'symlink') { const alias = join(root, 'alias'); await symlink(file, alias); files = [alias]; }
    if (mode === 'directory') files = [root];
    if (mode === 'duplicate') files = [file, file];
    if (mode === 'hardlink') { const alias = join(root, 'alias'); await link(file, alias); files = [file, alias]; }
    if (mode === 'glob') files = [join(root, '*.json')];
    if (mode === 'large') await writeFile(file, ' '.repeat(1024 * 1024 + 1));
    await expect(authorizationAdoptionPlan(project, { ...opts, evidenceFiles: files })).rejects.toThrow(/adoption/);
  });
  it.each(['json', 'hitl', 'deny', 'manifest'])('fails closed on malformed %s policy', async mode => {
    if (mode === 'json') await writeFile(configPath(), '{');
    if (mode === 'hitl') await config({ authorization: auth({ enabled: true }) });
    if (mode === 'deny') await config({ authorization: auth(undefined, { permissions: { bad: { effect: 'deny', actions: 'read' } } }) });
    if (mode === 'manifest') { const file = await manifest(REPO_ACCESS_MANIFEST_PATHS[0]); await writeFile(file, 'defaultPolicy: allow\nrepos: []'); }
    await expect(authorizationAdoptionPlan(project, opts)).rejects.toThrow(/malformed-policy/);
  });
  it('is deterministic and leaves project, HOME and state paths, bytes and mtimes unchanged', async () => {
    const file = await evidence();
    await mkdir(join(home, 'state'), { recursive: true }); await writeFile(join(home, 'state', 'existing-index.json'), '{}');
    await mkdir(join(project, '.aiwg/effects'), { recursive: true }); await writeFile(join(project, '.aiwg/effects/authorization-index.json'), '{}');
    const before = await snapshot(root);
    const first = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] })).toEqual(first);
    expect(await snapshot(root)).toEqual(before);
  });
  it.each(['changed', 'added', 'removed', 'replaced'])('detects %s inputs after capture', async mode => {
    const capture = new AdoptionInputs(), file = join(root, 'race.json');
    if (mode !== 'added') await writeFile(file, 'before');
    await capture.read(file, 'evidence');
    if (mode === 'removed' || mode === 'replaced') await rm(file);
    if (mode !== 'removed') await writeFile(file, 'after');
    await expect(capture.recheck()).rejects.toThrow(/stale-input/);
  });
  it('retains unknown exclusion controls and cannot project a proposal across them', async () => {
    await manifest(REPO_ACCESS_MANIFEST_PATHS[0]);
    const path = join(project, REPO_ACCESS_MANIFEST_PATHS[0]);
    const raw = JSON.parse(await readFile(path, 'utf8')); raw.excludedResources = ['SECRET_CANARY'];
    await writeFile(path, JSON.stringify(raw));
    const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.proposals).toEqual([]); expect(plan.unrepresentable.some(i => i.field === 'excludedResources')).toBe(true);
    expect(plan.preserved.some(i => i.field === 'excludedResources' && i.kind === 'deny')).toBe(true);
    expect(JSON.stringify(plan)).not.toContain('SECRET_CANARY');
  });
  it('rejects conflicting selected records for the same grant identity', async () => {
    const first = await evidence(), second = await evidence(g => { g.scope.resources = ['other.md']; }, 'other.json');
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [first, second] });
    expect(plan.proposals).toEqual([]); expect(plan.findings.filter(f => f.field === 'grantId')).toHaveLength(2);
  });
  it('preserves offline bundles as ambiguous evidence without trusting their own root', async () => {
    const file = join(root, 'bundle.json');
    const bundle = JSON.parse(await readFile(resolve('test/fixtures/effects/valid/bundle.complete.json'), 'utf8'));
    await writeFile(file, JSON.stringify(bundle));
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toEqual([]); expect(plan.findings.some(f => f.field === 'trustRoot')).toBe(true);
    for (const signature of bundle.trustRoot.signatures) for (const [field, value] of Object.entries(signature)) {
      if (field === 'sig' && typeof value === 'string') expect(JSON.stringify(plan)).not.toContain(value);
    }
  });
  it('fails the complete plan if a captured config changes before publication', async () => {
    const original = AdoptionInputs.prototype.recheck;
    vi.spyOn(AdoptionInputs.prototype, 'recheck').mockImplementationOnce(async function(this: AdoptionInputs) {
      await config({ delivery: { mode: 'direct' } }); await original.call(this);
    });
    await expect(authorizationAdoptionPlan(project, opts)).rejects.toThrow(/stale-input/);
  });
  it('captures governing workspace inputs and matches the native parent bindings', async () => {
    await mkdir(join(root, '.aiwg'));
    await writeFile(join(root, '.aiwg/aiwg.config'), JSON.stringify({ ...emptyConfig(), workspace: { name: 'parent' },
      repos: [{ name: 'example/repo', path: 'project', allowed: ['read'] }] }));
    await config({ workspace: { member_of: '..' } });
    const plan = await authorizationAdoptionPlan(project, explicit);
    expect(plan.inputs.some(i => i.path === join(root, '.aiwg/aiwg.config') && i.status === 'read')).toBe(true);
    const request = plan.proposals[0].request!.arguments;
    vi.useFakeTimers(); vi.setSystemTime(at);
    const prepared = await prepareAuthorizationGrant(project, request as any, { id: 'operator', sessionId: 'test' });
    expect(prepared.grant.scope.targets).toEqual(['repo:example/repo', ...[project, root].sort().map(path => `workspace:${path}`)]);
    expect(authorizationGrantSummary(prepared.grant)[1]).toBe(`Scope digest: ${plan.proposals[0].digest}.`);
  });
  it('does not repair indexes when inspecting a real signed grant record', async () => {
    const { openEffectLedger, initLedgerKeyring } = await import('../../../src/effects/ledger.js');
    const { staticKeyProvider } = await import('../../../src/effects/keys.js');
    const { memoryCheckpointSink } = await import('../../../src/effects/checkpoint-sinks.js');
    const { recordAuthorizationGrant } = await import('../../../src/effects/authorization-store.js');
    const { testKey, scope } = await import('../effects/helpers.js');
    const file = await evidence(); const grant = JSON.parse(await readFile(file, 'utf8'));
    const ledger = openEffectLedger({ projectDir: project, scope, writer: 'writer-a', keyProvider: staticKeyProvider(testKey('adoption')),
      sink: memoryCheckpointSink(), clock: () => Date.parse(at) });
    await initLedgerKeyring(ledger);
    await recordAuthorizationGrant(ledger, grant);
    const index = join(ledger.paths().root, 'authorization-index.json'); await rm(index);
    const segment = join(ledger.paths().segments, 'writer-a.jsonl');
    const before = await snapshot(root);
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [segment] });
    expect(plan.proposals).toHaveLength(1); expect(await snapshot(root)).toEqual(before);
    expect(JSON.stringify(plan)).not.toContain('signatures');
  });
  it('treats digest-only receipts as non-reconstructable evidence', async () => {
    const receipt = JSON.parse(await readFile(resolve('test/fixtures/policy/valid/hitl-receipt.standard.json'), 'utf8'));
    const file = join(root, 'receipt.json'); await writeFile(file, JSON.stringify(receipt));
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    expect(plan.proposals).toEqual([]); expect(plan.unrepresentable.some(i => i.field === 'scope')).toBe(true);
  });
  it('the actual MCP tool displays the same digest and question and writes nothing on decline', async () => {
    vi.useFakeTimers(); vi.setSystemTime(at);
    const file = await evidence(), plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    const { registerAuthorizationTools } = await import('../../../src/mcp/tools/authorization.mjs');
    const handlers = new Map<string, any>(); let question = '';
    const server: any = { registerTool: (name: string, _definition: any, handler: any) => handlers.set(name, handler),
      server: { getClientCapabilities: () => ({ elicitation: { form: {} } }), transport: { send: async () => {} },
        elicitInput: async (params: any) => {
          question = params.message; await server.server.transport.send({ method: 'elicitation/create', id: 7, params });
          return { action: 'decline' };
        } } };
    registerAuthorizationTools(server, { projectRoot: project, authorizationTimeoutMs: 1000 });
    const before = await snapshot(root);
    const result = await handlers.get('aiwg_authorization_grant_request')(plan.proposals[0].request!.arguments, { sessionId: 'test-session' });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ status: 'declined' });
    expect(question).toContain(`Scope digest: ${plan.proposals[0].digest}.`);
    const golden = await readFile(resolve('test/fixtures/policy/native-grant-question.txt'), 'utf8');
    expect(question).toBe(golden.trimEnd().replaceAll('__WORKSPACE__', project).replaceAll('__DIGEST__', plan.proposals[0].digest!));
    expect(await snapshot(root)).toEqual(before);
  });
  it('matches the unchanged native scope digest and full question bytes, including workspace targets', async () => {
    vi.useFakeTimers(); vi.setSystemTime(at);
    const file = await evidence();
    const plan = await authorizationAdoptionPlan(project, { ...opts, evidenceFiles: [file] });
    const proposal = plan.proposals[0], request = proposal.request!.arguments;
    const prepared = await prepareAuthorizationGrant(project, request as any, { id: 'operator', sessionId: 'test' });
    expect(authorizationGrantSummary(prepared.grant)[1]).toBe(`Scope digest: ${proposal.digest}.`);
    expect(prepared.grant.scope).toEqual(proposal.scope);
    const golden = await readFile(resolve('test/fixtures/policy/native-grant-question.txt'), 'utf8');
    expect(authorizationGrantQuestion(prepared.grant)).toBe(golden.trimEnd().replaceAll('__WORKSPACE__', project).replaceAll('__DIGEST__', proposal.digest!));
  });
});
