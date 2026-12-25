// Operator acceptance must land inside the one-hour candidate scope; a late acceptance saves nothing and names the reason.
import { afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ expires: null as number | null, saved: 0 }));
vi.mock('../../../tools/security/piv/qualification-api.mjs', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  impl: async (name: string) => ({
    'effects/host-registry/files.mjs': { accountPaths: () => { state.saved++; throw new Error('WRITE_PATH_REACHED'); } },
    'effects/host-registry/store.mjs': { readJevRegistry: async () => ({}) },
    'effects/host-registry/operation.js': { objectDigest: () => 'sha256:x' },
    'effects/host-registry/hardware-qualification.js': { hardwareResourcesDigest: () => 'sha256:x', registeredHardwareTools: () => ({}), HARDWARE_QUALIFICATION_OUTCOMES: ['a'] },
    'effects/host-registry/schema.mjs': { validateShape: () => {} },
    'effects/host-registry/hardware-qualification-policy.js': { hardwareCaseSatisfied: () => true },
    'effects/host-registry/hardware-bootstrap.js': { hardwareCandidateExpiresAt: () => state.expires },
  } as Record<string, unknown>)[name],
}));
import { recordQualification } from '../../../tools/security/piv/qualification-record.mjs';
const context = (confirm = vi.fn(async () => {})) => ({ confirm, measuredMaxMs: 1000, dependencies: {},
  report: { phases: [{ id: 'a', status: 'passed' }], unmetCriteria: [], operatorAccepted: false } }) as any;
afterEach(() => { vi.useRealTimers(); state.expires = null; state.saved = 0; });

it('refuses before the prompt once the candidate window has passed', async () => {
  state.expires = Date.now() - 1; const ctx = context();
  await expect(recordQualification(ctx)).rejects.toMatchObject({ pivReason: 'PIV_ACCEPTANCE_WINDOW_EXPIRED' });
  expect(ctx.confirm).not.toHaveBeenCalled(); expect(ctx.report.operatorAccepted).toBe(false); expect(state.saved).toBe(0);
});
it('refuses after the prompt when the window expired while the operator was reading, saving nothing', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  state.expires = Date.now() + 60_000;
  const ctx = context(vi.fn(async () => { vi.setSystemTime(new Date('2026-12-24T16:00:00Z')); }));
  await expect(recordQualification(ctx)).rejects.toMatchObject({ pivReason: 'PIV_ACCEPTANCE_WINDOW_EXPIRED' });
  expect(ctx.confirm).toHaveBeenCalledTimes(1); expect(ctx.report.operatorAccepted).toBe(false); expect(state.saved).toBe(0);
});
it('shows the acceptance deadline in the prompt and proceeds to saving inside the window', async () => {
  state.expires = Date.now() + 600_000; const ctx = context();
  await expect(recordQualification(ctx)).rejects.toThrow('WRITE_PATH_REACHED');
  expect(ctx.confirm.mock.calls[0][0]).toMatch(/Accept by .+ \(one hour after this run started using the key\)/);
  expect(ctx.report.operatorAccepted).toBe(true); expect(state.saved).toBe(1);
});
