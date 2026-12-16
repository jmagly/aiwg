// Verify preview and dispatch decisions without requiring an enrolled signing identity.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { authorizeConfigWrite, dispatchAdminConfigArgs, adminConfigOptions } from '../../../src/config/administrative-config.js';
import { gateCapturedConfigWrite } from '../../../src/config/captured-config-gate.js';
let home: string, project: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'admin-config-edges-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); project = join(home, 'project'); mkdirSync(project); });
afterEach(() => { vi.restoreAllMocks(); restore(); rmSync(home, { recursive: true, force: true }); });
it.each(['delivery.mode', 'authorization.hitl'])('prints an unenrolled %s preview without an explicit sink', async key => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await authorizeConfigWrite(project, key, {}, { options: { dryRun: true } })).toBe(true);
  expect(JSON.parse(log.mock.calls[0][0])).toEqual({ dryRun: true, config: {} });
  expect(await authorizeConfigWrite(project, key, {})).toBe(false);
});
it('allows the common config writer through when no source is enrolled', async () => { await expect(gateCapturedConfigWrite(project, {})).resolves.toBeUndefined(); });
it.each([['show'], ['set', '--apply'], ['set', '--propose=x'], ['set', 'delivery.mode', 'local'], ['set', 'rules', '{}']].map(args => [args]))('leaves non-review dispatch to the existing owner: %j', async args => {
  const run = vi.fn(); expect(await dispatchAdminConfigArgs(args, run)).toBe(false); expect(run).not.toHaveBeenCalled();
});
it('keeps admin options scoped to the reviewed callback and strips only dry-run', async () => {
  const args = ['set', '--target', project, 'rules', '{}', '--dry-run'];
  const run = vi.fn(async received => { expect(received).toEqual(args.slice(0, -1)); expect(adminConfigOptions()).toMatchObject({ dryRun: true }); });
  expect(await dispatchAdminConfigArgs(args, run)).toBe(true); expect(run).toHaveBeenCalledOnce(); expect(adminConfigOptions()).toEqual({});
});
