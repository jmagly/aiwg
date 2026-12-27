// Second-review regressions use real host writers and synthetic PIV children in isolated accounts.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
import { reviewedTools, guardQualificationWrite, invalidationGate } from '../../../tools/security/piv/qualification-plan.mjs';
import { selectCandidate } from '../../../tools/security/piv/qualification-candidate.mjs';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import { emptyRegistry } from '../../../src/effects/host-registry/operation.js';
import { fileDigest } from './process-signer-helpers.js';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
it('F01 first adoption with no host registry completes through the real public writers', async () => {
  fixture = await pivQualificationFixture(state, { noRegistry: true });
  expect(await readJevRegistry()).toBeNull();
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.exitCode, JSON.stringify(result.report)).toBe(0);
  const view = (await readJevRegistry())!;
  expect(view.registry.projects).toHaveLength(1);
  expect(view.registry.providers.filter(p => p.kind === 'file')).toHaveLength(1);
  expect(view.registry.providers.find(p => p.kind === 'hardware')!.qualification?.digest).toBe(result.record!.digest);
}, 60_000);
it.each([1, 2, 3])('F01 refusal at adoption prompt %s leaves no run-owned partial state', async prompt => {
  fixture = await pivQualificationFixture(state, { noRegistry: true });
  let calls = 0;
  fixture.dependencies.interaction.confirm = async () => { if (++calls === prompt) throw new Error('OPERATOR_CONSENT_DECLINED'); };
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.report.unmetCriteria).toContain('OPERATOR_CONSENT_DECLINED');
  expect(await readJevRegistry()).toBeNull();
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual([]);
  expect(existsSync(join(fixture.h.security, 'qualification-routines'))).toBe(false);
});
it('F01 a registry created during first adoption review is preserved and run-owned files are removed', async () => {
  fixture = await pivQualificationFixture(state, { noRegistry: true });
  let concurrent: Buffer | undefined;
  fixture.dependencies.interaction.confirm = async () => {
    if (!concurrent) { fixture.h.save(); concurrent = readFileSync(fixture.h.registryFile); }
  };
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.report.unmetCriteria).toContain('PIV_REGISTRY_CHANGED');
  expect((await readJevRegistry())!.bytes).toEqual(concurrent);
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual([]);
});
it('F01 the null consent view preserves the prepared absence recheck', async () => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const registry = emptyRegistry(), recheck = vi.fn(async () => { throw new Error('REGISTRY_CAS_CONFLICT'); });
  const prepared = await guardQualificationWrite({}, { view: null, registry, recheck });
  expect(prepared.view).toBeNull();
  await expect(prepared.recheck()).rejects.toThrow('REGISTRY_CAS_CONFLICT');
  expect(recheck).toHaveBeenCalledOnce();
});
async function qualifiedCandidate() {
  fixture = await pivQualificationFixture(state);
  const first = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(first.exitCode, JSON.stringify(first.report)).toBe(0);
  const registry = (await readJevRegistry())!.registry;
  const provider = registry.providers.find(p => p.kind === 'hardware')!;
  return { registry, provider };
}
it('F02 concurrent grant-required enrollment between selection and adoption preserves the live qualification', async () => {
  const { registry, provider } = await qualifiedCandidate();
  fixture.options.workspace = join(fixture.h.home, 'second-qualification'); mkdirSync(fixture.options.workspace, { mode: 0o700 });
  let concurrentBytes: Buffer | undefined;
  const result = await qualifyPiv(fixture.options, { ...fixture.dependencies, runStarted: () => {
    const consumer = registry.projects.find(p => p.id === fixture.otherProject.id)!;
    consumer.adminPolicy = 'grant-required';
    consumer.approvals = structuredClone(registry.projects.find(p => p.approvals.some(a => a.providerRef === provider.id))!.approvals);
    Object.assign(fixture.h.registry, registry); fixture.h.save();
    concurrentBytes = readFileSync(fixture.h.registryFile);
  } });
  expect(concurrentBytes).toBeDefined();
  expect(result.report.unmetCriteria).toContain('PIV_ADMINISTRATIVE_GRANT_REQUIRED');
  expect((await readJevRegistry())!.bytes).toEqual(concurrentBytes);
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
}, 60_000);
it.each(['initial', 'recheck'])('F02 checks grant-required membership at %s even when the digest is unchanged', async when => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const before = emptyRegistry(), provider = { id: 'candidate', qualification: { digest: 'old' } } as any;
  before.providers.push(provider);
  const ctx: any = { options: {}, confirm: vi.fn() };
  await invalidationGate(ctx, before, before, provider);
  const prepared = { view: { registry: before }, registry: structuredClone(before), recheck: vi.fn() };
  const enroll = () => before.projects.push({ adminPolicy: 'grant-required', routine: {}, approvals: [{ providerRef: provider.id }] } as any);
  if (when === 'initial') { enroll(); await expect(guardQualificationWrite(ctx, prepared)).rejects.toThrow('PIV_ADMINISTRATIVE_GRANT_REQUIRED'); }
  else { await guardQualificationWrite(ctx, prepared); enroll(); await expect(prepared.recheck()).rejects.toThrow('PIV_ADMINISTRATIVE_GRANT_REQUIRED'); }
});
async function syntheticCandidate() {
  fixture = await pivQualificationFixture(state);
  const registry = fixture.h.registry;
  const ctx: any = { options: fixture.options, bootstrapProjectId: 'project-test', measured: { publicKey: fixture.f.record().publicSpkiDer }, modulePath: fixture.f.tool.path };
  const { provider } = await selectCandidate(ctx, registry);
  provider.qualification = { digest: 'sha256:' + '1'.repeat(64) }; registry.providers.push(provider);
  return { ctx, registry, provider };
}
it.each(['argument', 'registry'])('F03 a zero-padded %s serial reuses the physical provider', async padded => {
  const { ctx, registry, provider } = await syntheticCandidate();
  if (padded === 'argument') ctx.options = { ...fixture.options, 'device-serial': '00012345678' };
  else provider.serial = '00012345678';
  expect(await selectCandidate(ctx, registry)).toMatchObject({ existing: true, provider: { id: provider.id } });
});
it.each(['duplicate', 'prototype', 'invalid-utf8'])('F05 descriptor review rejects %s JSON before bootstrap', async fault => {
  fixture = await pivQualificationFixture(state, { toolRecords: true });
  const path = join(fixture.h.staging, 'python-tool.json'), valid = readFileSync(path, 'utf8');
  const bytes = fault === 'duplicate' ? valid.replace('{', '{"id":"shadow",')
    : fault === 'prototype' ? valid.replace('{', '{"__proto__":{},') : Buffer.concat([Buffer.from(valid), Buffer.from([0xff])]);
  writeFileSync(path, bytes, { mode: 0o600 });
  await expect(reviewedTools({ options: fixture.options })).rejects.toThrow('REGISTRY_JSON_INVALID');
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
});
it('F05 descriptor bytes changed after review cannot be registered even if both records are valid', async () => {
  fixture = await pivQualificationFixture(state, { toolRecords: true });
  const path = join(fixture.h.staging, 'python-tool.json');
  const result = await qualifyPiv(fixture.options, { ...fixture.dependencies, runStarted: () => {
    // Whitespace alone changes the byte snapshot while leaving the parsed descriptor valid.
    writeFileSync(path, readFileSync(path, 'utf8') + '\n', { mode: 0o600 });
  } });
  expect(result.report.unmetCriteria).toContain('PIV_REVIEWED_DESCRIPTOR_CHANGED');
  expect((await readJevRegistry())!.registry.tools).toEqual([]);
});
it('F05 reviewed tools retain their actual protected descriptor byte digest', async () => {
  fixture = await pivQualificationFixture(state, { toolRecords: true });
  const ctx: any = { options: fixture.options }; await reviewedTools(ctx);
  expect(ctx.newTools[0].digest).toBe(fileDigest(ctx.newTools[0].path));
});
it.each(['id', 'qualification'])('F06 candidate scope entry refuses changed target %s since consent', async fault => {
  const { ctx, registry, provider } = await syntheticCandidate();
  await invalidationGate(ctx, registry, registry, provider);
  if (fault === 'id') provider.id += '-replacement'; else provider.qualification = { digest: 'sha256:' + '9'.repeat(64) };
  await expect(selectCandidate(ctx, registry)).rejects.toThrow('PIV_QUALIFICATION_TARGET_CHANGED');
}, 60_000);
it('F06 attachment guard refuses a replacement qualification even with no resource invalidation', async () => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const registry = emptyRegistry(), provider = { id: 'candidate', qualification: { digest: 'old' } } as any;
  registry.providers.push(provider);
  const ctx: any = { options: {}, confirm: vi.fn() }; await invalidationGate(ctx, registry, registry, provider);
  provider.qualification = { digest: 'replacement' };
  await expect(guardQualificationWrite(ctx, { view: { registry }, registry, recheck: vi.fn() })).rejects.toThrow('PIV_QUALIFICATION_TARGET_CHANGED');
});
it('F06 qualification replaced during acceptance cannot be overwritten by attachment', async () => {
  const { provider } = await qualifiedCandidate();
  const confirm = fixture.dependencies.interaction.confirm;
  let concurrent: Buffer | undefined;
  fixture.dependencies.interaction.confirm = async (display, expected) => {
    await confirm(display, expected);
    if (expected === 'accept-qualification') {
      const live = (await readJevRegistry())!.registry;
      live.providers.find(p => p.id === provider.id)!.qualification = { digest: 'sha256:' + '9'.repeat(64) };
      Object.assign(fixture.h.registry, live); fixture.h.save(); concurrent = readFileSync(fixture.h.registryFile);
    }
  };
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(concurrent).toBeDefined();
  expect(result.report.unmetCriteria).toContain('PIV_QUALIFICATION_TARGET_CHANGED');
  expect((await readJevRegistry())!.bytes).toEqual(concurrent);
}, 120_000);
it('F03 zero-padded serial requalification preserves ownership and the registered report identity', async () => {
  const { provider } = await qualifiedCandidate();
  fixture.options['device-serial'] = '00012345678';
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.exitCode, JSON.stringify(result.report)).toBe(0);
  const matches = (await readJevRegistry())!.registry.providers.filter(p => p.kind === 'hardware');
  expect(matches).toHaveLength(1); expect(matches[0].id).toBe(provider.id);
  expect(result.report.device.serial).toBe(provider.serial);
}, 120_000);
it.each(['initial', 'recheck'])('R04 checks every consented hardware provider for grant-required enrollment at %s', async when => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const before = emptyRegistry(), candidate = { id: 'candidate', qualification: null } as any;
  const affected = { id: 'other-hardware', kind: 'hardware', qualification: { digest: 'old' } } as any;
  before.providers.push(candidate, affected);
  const ctx: any = { qualificationTarget: { id: candidate.id, qualification: null },
    invalidationConsent: [{ id: affected.id, kind: 'hardware', qualification: 'old' }] };
  const prepared = { view: { registry: before }, registry: structuredClone(before), recheck: vi.fn() };
  const enroll = () => before.projects.push({ adminPolicy: 'grant-required', routine: {}, approvals: [{ providerRef: affected.id }] } as any);
  if (when === 'initial') { enroll(); await expect(guardQualificationWrite(ctx, prepared)).rejects.toThrow('PIV_ADMINISTRATIVE_GRANT_REQUIRED'); }
  else { await guardQualificationWrite(ctx, prepared); enroll(); await expect(prepared.recheck()).rejects.toThrow('PIV_ADMINISTRATIVE_GRANT_REQUIRED'); }
});
