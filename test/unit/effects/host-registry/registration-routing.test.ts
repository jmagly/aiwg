// Registration preview, proposal approval and recovery retain each provider's owning gate.
import { beforeEach, expect, it, vi } from 'vitest';
const gates = vi.hoisted(() => ({ hardware: vi.fn(), source: vi.fn(), validateSource: vi.fn(),
  prepareHardware: vi.fn(), prepareSource: vi.fn(), verifyHardware: vi.fn(), verifySource: vi.fn(), record: {} as any }));
vi.mock('../../../../src/effects/host-registry/registration.js', () => ({ prepareRegistration: gates.prepareHardware,
  recheckRegistration: gates.hardware, verifyRegistrationSource: gates.verifyHardware }));
vi.mock('../../../../src/effects/host-registry/source-registration.js', () => ({ prepareSourceRegistration: gates.prepareSource,
  recheckSourceRegistration: gates.source, validateSourceRegistration: gates.validateSource, verifySourceRegistration: gates.verifySource }));
vi.mock('../../../../src/effects/host-registry/files.mjs', () => ({ accountPaths: () => ({ account: { uid: 1 } }),
  checkedAncestors: () => () => {}, checkedFile: () => Buffer.from(JSON.stringify(gates.record)) }));
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareRegisteredRecord, recheckRegisteredRecord, verifyRegisteredRecord } from '../../../../src/effects/host-registry/registration-routing.js';
import type { PreparedOperation } from '../../../../src/effects/host-registry/operation.js';
beforeEach(() => { vi.clearAllMocks(); gates.record = {}; });
const prepared = (kind: string): PreparedOperation => ({ registry: { providers: [{ id: 'candidate', kind }] },
  view: { registry: { providers: [] } }, plan: { inputPreimages: [] }, project: { workspace: { path: '/fixture' } } } as any);

it.each(['hardware', 'vault-kv-v2', 'tpm-credential', 'onepassword', 'bitwarden', 'keychain', 'file', 'transit'])(
  'routes %s descriptors through one registration owner', async kind => {
    gates.record = { kind };
    const args = parseRegistryArgs(['--workspace', '/fixture', '--record-kind', 'provider', '--record-file', '/fixture/public.json']);
    await prepareRegisteredRecord(args);
    expect(gates.prepareHardware).toHaveBeenCalledTimes(kind === 'hardware' ? 1 : 0);
    expect(gates.prepareSource).toHaveBeenCalledTimes(kind === 'hardware' ? 0 : 1);
  });
it.each(['tool', 'credential-input', 'qualification'])('routes shared %s descriptors through the source owner', async kind => {
  gates.record = { path: '/fixture/op' };
  await prepareRegisteredRecord(parseRegistryArgs(['--record-kind', kind, '--record-file', '/fixture/public.json']));
  expect(gates.prepareSource).toHaveBeenCalledOnce(); expect(gates.prepareHardware).not.toHaveBeenCalled();
});
it('keeps the PKCS#11 module tool gate', async () => {
  gates.record = { path: '/fixture/libykcs11.so.2' };
  await prepareRegisteredRecord(parseRegistryArgs(['--record-kind', 'tool', '--record-file', '/fixture/public.json']));
  expect(gates.prepareHardware).toHaveBeenCalledOnce(); expect(gates.prepareSource).not.toHaveBeenCalled();
});
it.each(['hardware', 'source', 'module', 'credential-input', 'qualification'])(
  'N2 acquires one byte snapshot and passes it unchanged to the %s owner', async lane => {
    const kind = lane === 'hardware' || lane === 'source' ? 'provider' : lane === 'module' ? 'tool' : lane;
    const bytes = Buffer.from(JSON.stringify(lane === 'hardware' ? { kind: 'hardware' } : lane === 'module'
      ? { path: '/fixture/libykcs11.so.2' } : { kind: 'onepassword' }));
    const reader = vi.fn(() => bytes);
    const args = parseRegistryArgs(['--record-kind', kind, '--record-file', '/fixture/public.json']);
    await prepareRegisteredRecord(args, reader);
    expect(reader).toHaveBeenCalledExactlyOnceWith(args);
    const owner = lane === 'hardware' || lane === 'module' ? gates.prepareHardware : gates.prepareSource;
    expect(owner).toHaveBeenCalledExactlyOnceWith(args, bytes);
    expect(owner.mock.calls[0][1]).toBe(bytes);
  });
it.each([false, true])('keeps hardware qualification on proposal/recovery (recovery=%s)', async recovery => {
  const operation = prepared('hardware');
  gates.hardware.mockRejectedValueOnce(new Error('HARDWARE_QUALIFICATION_REQUIRED'));
  await expect(recheckRegisteredRecord(operation, recovery)).rejects.toThrow('HARDWARE_QUALIFICATION_REQUIRED');
  expect(gates.source).not.toHaveBeenCalled(); expect(gates.validateSource).not.toHaveBeenCalled();
});
it.each([false, true])('keeps source validation on proposal/recovery (recovery=%s)', async recovery => {
  await recheckRegisteredRecord(prepared('onepassword'), recovery);
  expect(recovery ? gates.validateSource : gates.source).toHaveBeenCalledOnce();
  expect(gates.hardware).not.toHaveBeenCalled();
});
it.each(['hardware', 'onepassword', 'file', 'transit'])('retains the %s precommit gate after proposal reload', async kind => {
  await verifyRegisteredRecord(prepared(kind));
  expect(gates.verifyHardware).toHaveBeenCalledTimes(kind === 'hardware' ? 1 : 0);
  expect(gates.verifySource).toHaveBeenCalledTimes(kind === 'hardware' ? 0 : 1);
});
