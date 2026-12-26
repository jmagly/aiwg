// Execute every required driver without hardware, preserving native form and resolver checks end to end.
import { afterEach, expect, it, vi } from 'vitest';
import { closeSync, openSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { treeBytes } from '../../fixtures/effects/authorization-trust-authoring.js';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { qualifyPiv } from '../../../tools/security/qualify-piv-signer.mjs';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import * as registrationRouting from '../../../src/effects/host-registry/registration-routing.js';
import { registeredHardwareTools } from '../../../src/effects/host-registry/hardware-qualification.js';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
it('full fake run writes a digest-linked record accepted by the real resolver, including one opted-in wrong PIN', async () => {
  fixture = await pivQualificationFixture(state, { wrongPin: true, toolRecords: true });
  const routed = vi.spyOn(registrationRouting, 'prepareRegisteredRecord');
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.report.phases.map((p: any) => [p.id, p.status, p.reason]), JSON.stringify(result.report)).toEqual(expect.arrayContaining([['native-approval', 'passed', 'NATIVE_V3_ONE_PIN_ONE_TOUCH']]));
  expect(result.exitCode, JSON.stringify(result.report)).toBe(0);
  expect(routed.mock.calls.some(([args]) => args.flags.get('record-kind') === 'tool')).toBe(true);
  const view = (await readJevRegistry())!, provider = view.registry.providers.find(p => p.kind === 'hardware')!;
  expect(() => registeredHardwareTools(provider as any, view.registry)).not.toThrow();
  expect(view.registry.projects.find(p => p.id === fixture.otherProject.id)).toEqual(fixture.otherProject);
  expect(treeBytes(fixture.h.workspace)).toEqual(fixture.otherBytes);
  expect(existsSync(join(fixture.options.workspace, '.git/refs/aiwg/effects/custom/checkpoint'))).toBe(true);
  expect(result.record).toBeDefined(); expect(statSync(result.record!.path).mode & 0o777).toBe(0o600);
  expect(statSync(join(fixture.h.security, 'qualification')).mode & 0o777).toBe(0o700);
  expect(result.report.counts).toEqual({ nativeCaptures: 1, pinPrompts: 6, touches: 2, routinePrompts: 0 });
  expect(result.report.phases.filter((p: any) => ['cancel', 'remove', 'deadline', 'wrong-pin-once'].includes(p.id)).every((p: any) => p.newGrants === 0)).toBe(true);
  expect(result.report.protectedFiles.every((p: any) => p.before === p.after)).toBe(true);
  expect(readFileSync(result.path, 'utf8')).not.toMatch(/SECRET_CANARY|PRIVATE KEY|76543210|synthetic-pin/);
  expect(fixture.operatorEvents.filter(e => e === 'wrong-pin-once')).toHaveLength(1);
// Runs every qualification phase through fake vendor helpers: about 21 s idle, 30 s on one core, past 60 s on a loaded CI shard (#5084).
}, 180_000);
it.each(['preflight', 'native-approval', 'counts', 'boundary-vectors', 'cancel', 'remove', 'deadline', 'acceptance'])(
  'failed or blocked required gate %s never produces a qualification record', async fail => {
    fixture = await pivQualificationFixture(state, { fail, pkcs11: true });
    const result = await qualifyPiv(fixture.options, fixture.dependencies);
    expect(result.exitCode, JSON.stringify(result.report)).not.toBe(0); expect(result.record).toBeUndefined();
    expect(result.report.unmetCriteria.length).toBeGreaterThan(0);
    const expectedPhase = ['native-approval', 'counts'].includes(fail) ? 'native-approval' : fail;
    if (fail !== 'acceptance') {
      const index = result.report.phases.findIndex((p: any) => p.id === expectedPhase);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(['failed', 'blocked']).toContain(result.report.phases[index].status);
      expect(result.report.phases.slice(0, index).every((p: any) => p.status === 'passed'), JSON.stringify(result.report)).toBe(true);
    } else expect(result.report.counts.nativeCaptures).toBe(1);
    // Acceptance failure happens before any qualification file is created.
    expect(existsSync(join(fixture.h.security, 'qualification'))).toBe(false);
    expect(readFileSync(result.path, 'utf8')).not.toMatch(/SECRET_CANARY|76543210|PRIVATE KEY/);
  }, 60000);

it('full fake PKCS#11 shim run exercises the real ctypes helper and produces an accepted record', async () => {
  fixture = await pivQualificationFixture(state, { pkcs11: true });
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.exitCode, JSON.stringify(result.report)).toBe(0);
  const view = (await readJevRegistry())!, provider = view.registry.providers.find(p => p.kind === 'hardware')!;
  expect(() => registeredHardwareTools(provider as any, view.registry)).not.toThrow();
  expect(view.registry.projects.find(p => p.id === fixture.otherProject.id)).toEqual(fixture.otherProject);
  expect(treeBytes(fixture.h.workspace)).toEqual(fixture.otherBytes);
  expect(existsSync(join(fixture.options.workspace, '.git/refs/aiwg/effects/custom/checkpoint'))).toBe(true);
  const trace = JSON.parse(readFileSync(join(fixture.f.directory, 'pkcs11-trace.json'), 'utf8'));
  expect(trace.filter((v: string) => v === 'C_Login')).toHaveLength(2);
  expect(trace.slice(-12)).toEqual(['C_Login', 'C_FindObjectsInit', 'C_FindObjects', 'C_FindObjectsFinal', 'C_GetAttributeValue', 'C_GetAttributeValue',
    'C_SignInit', 'C_Login', 'C_Sign', 'C_Logout', 'C_CloseSession', 'C_Finalize']);
}, 60000);
