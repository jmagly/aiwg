// Controller fault injection proves failed/blocked predecessors cannot invoke the record publisher.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ drivers: Array.from({ length: 15 }, () => vi.fn()), record: vi.fn(), bootstrap: vi.fn() }));
vi.mock('../../../tools/security/piv/qualification-bootstrap.mjs', () => ({ bootstrap: state.bootstrap }));
vi.mock('../../../tools/security/piv/qualification-record.mjs', () => ({ recordQualification: state.record }));
vi.mock('../../../tools/security/piv/phase-preflight.mjs', () => ({ preflight: state.drivers[0] }));
vi.mock('../../../tools/security/piv/phase-offline-root.mjs', () => ({ offlineRoot: state.drivers[1] }));
vi.mock('../../../tools/security/piv/phase-strict-enrollment.mjs', () => ({ strictEnrollment: state.drivers[2] }));
vi.mock('../../../tools/security/piv/phase-native-approval.mjs', () => ({ nativeApproval: state.drivers[3] }));
vi.mock('../../../tools/security/piv/phase-offline-bundle.mjs', () => ({ offlineBundle: state.drivers[4] }));
vi.mock('../../../tools/security/piv/phase-boundary-vectors.mjs', () => ({ boundaryVectors: state.drivers[5] }));
vi.mock('../../../tools/security/piv/phase-routine-separation.mjs', () => ({ routineSeparation: state.drivers[6] }));
vi.mock('../../../tools/security/piv/phase-cancel.mjs', () => ({ cancel: state.drivers[7] }));
vi.mock('../../../tools/security/piv/phase-remove.mjs', () => ({ remove: state.drivers[8] }));
vi.mock('../../../tools/security/piv/phase-deadline.mjs', () => ({ deadline: state.drivers[9] }));
vi.mock('../../../tools/security/piv/phase-wire-faults.mjs', () => ({ wireFaults: state.drivers[10] }));
vi.mock('../../../tools/security/piv/phase-wrong-pin-once.mjs', () => ({ wrongPinOnce: state.drivers[11] }));
vi.mock('../../../tools/security/piv/phase-successor.mjs', () => ({ successor: state.drivers[12] }));
vi.mock('../../../tools/security/piv/phase-historical-verification.mjs', () => ({ historicalVerification: state.drivers[13] }));
vi.mock('../../../tools/security/piv/phase-lost-quorum.mjs', () => ({ lostQuorum: state.drivers[14] }));
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
let directory: string;
beforeEach(() => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src'); directory = mkdtempSync(join(tmpdir(), 'piv-run-gate-'));
  for (const driver of state.drivers) driver.mockReset().mockResolvedValue({ status: 'passed', exitCode: 0, reason: 'SYNTHETIC_CONTROLLER_ONLY' });
  state.record.mockReset().mockResolvedValue({ digest: 'synthetic-controller-result' }); state.bootstrap.mockReset().mockImplementation(async (_ctx, run) => run());
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });
const run = (wrong = false) => qualifyPiv({ workspace: directory, 'evidence-dir': directory, operator: 'synthetic controller', ...(wrong ? { 'test-wrong-pin-once': true } : {}) }, { account: () => ({}), workspace: () => {}, terminal: () => {} });
it.each(['failed', 'blocked', 'not-run'])('required %s keeps the publisher uncalled and later required drivers stopped', async status => {
  state.drivers[3].mockResolvedValue({ status, reason: 'REQUIRED_MISSING' }); const result = await run(true);
  expect(result.exitCode).toBe(2); expect(state.record).not.toHaveBeenCalled(); expect(state.drivers[4]).not.toHaveBeenCalled(); expect(state.drivers[11]).not.toHaveBeenCalled();
  expect(result.report.unmetCriteria).toContain('native-approval');
});
it('required nonzero exit cannot be presented as passed', async () => {
  state.drivers[3].mockResolvedValue({ status: 'passed', exitCode: 1, reason: 'NONZERO' });
  expect((await run()).exitCode).toBe(2); expect(state.record).not.toHaveBeenCalled();
});
it('failed preflight never enters candidate bootstrap', async () => {
  const workspace = vi.fn(); state.drivers[0].mockResolvedValue({ status: 'blocked', reason: 'DEVICE_MISSING' });
  expect((await qualifyPiv({ workspace: directory, 'evidence-dir': directory, operator: 'synthetic' },
    { account: () => ({}), workspace, terminal: () => {} })).exitCode).toBe(2);
  expect(workspace).not.toHaveBeenCalled();
  expect(state.bootstrap).not.toHaveBeenCalled(); expect(state.record).not.toHaveBeenCalled();
});
it('bootstrap refusal is redacted, creates evidence and cannot call the publisher', async () => {
  state.bootstrap.mockRejectedValue(new Error('SECRET_CANARY_PIN=76543210')); const result = await run(); expect(result.exitCode).toBe(2);
  expect(state.record).not.toHaveBeenCalled(); expect(readFileSync(result.path, 'utf8')).not.toMatch(/SECRET_CANARY|76543210/);
});
it('complete required phases reach the publisher exactly once', async () => {
  expect((await run()).exitCode).toBe(0); expect(state.record).toHaveBeenCalledOnce();
});
