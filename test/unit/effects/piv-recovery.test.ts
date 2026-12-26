// Real public transactions and fake local PIV children prove retries reuse authority without duplicate keys.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { freshWorkspace } from '../../../tools/security/piv/qualification-account.mjs';
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import { registeredHardwareTools } from '../../../src/effects/host-registry/hardware-qualification.js';
import { saveEvidence } from '../../../tools/security/piv/qualification-evidence.mjs';
import { fileDigest } from './process-signer-helpers.js';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
it.each(['success', 'decline', 'abandoned', 'expiry', 'node-drift', 'tool-drift', 'new-workspace'])('requalifies the same provider after %s', async mode => {
  fixture = await pivQualificationFixture(state, { fail: mode === 'decline' ? 'declined' : mode === 'abandoned' ? 'root' : undefined });
  const confirm = fixture.dependencies.interaction.confirm;
  let now: ReturnType<typeof vi.spyOn> | undefined;
  if (mode === 'expiry') fixture.dependencies.interaction.confirm = async (display, expected) => {
    await confirm(display, expected);
    if (expected === 'accept-qualification') now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
  };
  const first = await qualifyPiv(fixture.options, fixture.dependencies);
  now?.mockRestore(); fixture.dependencies.interaction.confirm = confirm; fixture.setFailure();
  expect(first.exitCode, JSON.stringify(first.report)).toBe(['decline', 'abandoned', 'expiry'].includes(mode) ? 2 : 0);
  if (mode === 'decline') expect(first.report.unmetCriteria).toContain('OPERATOR_CONSENT_DECLINED');
  let view = (await readJevRegistry())!;
  const original = view.registry.providers.find(p => p.kind === 'hardware')!;
  const originalId = original.id, oldDigest = original.qualification?.digest;
  if (mode === 'node-drift') {
    const record = JSON.parse(readFileSync(first.record!.path, 'utf8')); record.runtimeVersion = 'v0.0.0';
    original.qualification = { digest: saveEvidence(join(fixture.h.security, 'qualification'), record).digest };
  }
  if (mode === 'tool-drift') {
    const path = join(fixture.f.directory, 'new-reviewed-dependency'); writeFileSync(path, 'public dependency', { mode: 0o600 });
    view.registry.tools[0].dependencies.push({ path, digest: fileDigest(path) });
  }
  if (mode.endsWith('drift')) {
    Object.assign(fixture.h.registry, view.registry); fixture.h.save();
    expect(() => registeredHardwareTools(original as any, view.registry)).toThrow('HARDWARE_QUALIFICATION_CHANGED');
  }
  if (mode === 'new-workspace') {
    fixture.options.workspace = join(fixture.h.home, 'second-qualification-workspace'); mkdirSync(fixture.options.workspace, { mode: 0o700 });
  }
  const retry = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(retry.exitCode, JSON.stringify(retry.report)).toBe(0);
  view = (await readJevRegistry())!;
  const matches = view.registry.providers.filter(p => p.publicSpkiDer === original.publicSpkiDer);
  expect(matches).toHaveLength(1); expect(matches[0].id).toBe(originalId);
  expect(matches[0].qualification?.digest).not.toBe(oldDigest);
  expect(() => registeredHardwareTools(matches[0] as any, view.registry)).not.toThrow();
  expect(JSON.stringify(retry.report)).not.toContain('DISTINCT_APPROVAL_KEY_REQUIRED');
}, 180_000);
it('resumes a bootstrap interrupted after adoption, retaining its recorded project and routine key', async () => {
  fixture = await pivQualificationFixture(state);
  const confirm = fixture.dependencies.interaction.confirm;
  let stopped = false;
  fixture.dependencies.interaction.confirm = async (display, expected) => {
    if (display.includes('"operation": "init"') && !stopped) { stopped = true; throw new Error('OPERATOR_CONSENT_DECLINED'); }
    await confirm(display, expected);
  };
  const first = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(first.exitCode).toBe(2); expect(stopped).toBe(true);
  const before = (await readJevRegistry())!.registry;
  const project = before.projects.find(p => p.workspace.path === fixture.options.workspace)!;
  const runDirectory = readdirSync(fixture.h.staging).find(name => name.startsWith('run-'))!;
  const progress = readFileSync(join(fixture.h.staging, runDirectory, 'bootstrap-progress.jsonl'), 'utf8');
  expect(progress).toContain('project:' + project.id); expect(progress).toContain(project.routine.custom!.providerRef);
  for (const alias of [false, true]) {
    const shared = structuredClone(before), routine = shared.providers.find(p => p.id === project.routine.custom!.providerRef)!;
    if (alias) shared.providers.push({ ...routine, id: 'shared-routine-alias' });
    shared.projects.find(p => p.id === fixture.otherProject.id)!.routine.custom!.providerRef = alias ? 'shared-routine-alias' : routine.id;
    Object.assign(fixture.h.registry, shared); fixture.h.save();
    await expect(freshWorkspace(fixture.options)).rejects.toThrow('PIV_WORKSPACE_RECOVERY_REQUIRED');
  }
  Object.assign(fixture.h.registry, before); fixture.h.save();
  fixture.dependencies.interaction.confirm = confirm;
  const retry = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(retry.exitCode, JSON.stringify(retry.report)).toBe(0);
  const after = (await readJevRegistry())!.registry;
  expect(after.projects.find(p => p.workspace.path === fixture.options.workspace)!.id).toBe(project.id);
  expect(after.providers.filter(p => p.kind === 'file')).toHaveLength(before.providers.filter(p => p.kind === 'file').length);
}, 180_000);
