// Public first-adopt proposals must bind dates and every raw policy source without applying them.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { prepareAdoptionRenewal, type AdoptionRenewalSource } from '../../../src/config/adoption-renewal.js';
import { main } from '../../../src/config/cli.js';
import { getConfigPath } from '../../../src/config/aiwg-config.js';
import { renewalDigest } from '../../../src/config/adoption-renewal-inputs.js';
import { accountPaths } from '../../../src/effects/host-registry/files.mjs';
import { validateShape } from '../../../src/effects/host-registry/schema.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';

const sampled = '2026-12-15T18:00:00.000Z';
const previous = '2026-10-01T00:00:00.000Z';
let root: string, workspace: string, home: string, restore: () => void;
const policy = () => ({ version: '1', enabled: true, reviewedAt: previous,
  expiresAt: '2026-10-31T00:00:00.000Z', maxAgeSeconds: 2592000, profiles: {}, deny: [], requireReview: [],
  tiers: { administrative: { categories: ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'],
    maxLifetimeSeconds: 3600, maxUses: 1, threshold: 1 } } });
function config(target = workspace, changes: Record<string, unknown> = {}) {
  mkdirSync(join(target, '.aiwg'), { recursive: true });
  writeFileSync(getConfigPath(target), JSON.stringify({ ...changes,
    authorization: { hitl: policy(), ...(changes.authorization as object ?? {}) } }, null, 2) + '\n', { mode: 0o600 });
}
function source(target = workspace, changes: Partial<AdoptionRenewalSource> = {}): AdoptionRenewalSource {
  return { target, reviewedAt: '2026-12-15T17:59:00.000Z', expiresAt: '2027-01-14T17:59:00.000Z',
    expectedPolicyDigest: renewalDigest(readFileSync(getConfigPath(target))), ...changes };
}
function argv(target = workspace) {
  const s = source(target);
  return ['set', '--target', target, '--key', 'authorization.hitl', '--prepare-adoption-renewal', '--reviewed-at', s.reviewedAt,
    '--expires-at', s.expiresAt, '--expected-policy-digest', s.expectedPolicyDigest, '--out', join(root, 'plan.json'), '--dry-run'];
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'adoption-renewal-'));
  home = join(root, 'home'); mkdirSync(home);
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  workspace = join(root, 'project with spaces'); mkdirSync(workspace); config();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(sampled);
});
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); rmSync(root, { recursive: true, force: true });
});
describe('date-only first-adopt preparation (N2/N3)', () => {
  it('records sampled preparedAt separately, binds raw bytes, and leaves policy and absent registry untouched', async () => {
    const before = readFileSync(getConfigPath(workspace));
    const result = await prepareAdoptionRenewal([source()]);
    expect(result.preparedAt).toBe(sampled);
    expect(result.appendix).toMatchObject({ workspace, expectedConfigDigest: renewalDigest(before),
      renewal: { preparedAt: sampled, sources: [{ beforeReviewedAt: previous,
        afterReviewedAt: '2026-12-15T17:59:00.000Z', source: { sourcePath: getConfigPath(workspace), copyPaths: [] } }] } });
    expect(() => validateShape('preEnrollmentAdminRepair', result.appendix)).not.toThrow();
    expect(readFileSync(getConfigPath(workspace))).toEqual(before);
    expect(existsSync(join(home, '.config/aiwg/security/key-registry.json'))).toBe(false);
  });
  it('allows the five-minute skew boundary without requiring exact equality', async () => {
    await expect(prepareAdoptionRenewal([source(workspace, { reviewedAt: '2026-12-15T18:05:00.000Z' })])).resolves.toBeDefined();
    await expect(prepareAdoptionRenewal([source(workspace, { reviewedAt: '2026-12-15T18:05:00.001Z' })])).rejects.toThrow('reviewedAt');
  });
  it('accepts unchanged reviewedAt for a current policy when expiry advances within its interval', async () => {
    const p = policy(); p.reviewedAt = sampled; p.expiresAt = '2026-12-16T18:00:00.000Z';
    config(workspace, { authorization: { hitl: p } });
    await expect(prepareAdoptionRenewal([source(workspace, { reviewedAt: sampled })])).resolves.toBeDefined();
  });
  it.each([
    ['2026-09-30T23:59:59.999Z', '2027-01-14T18:00:00.000Z', 'reviewedAt'],
    ['2026-12-15T18:00:00.000Z', '2027-01-14T18:00:00.001Z', 'interval'],
    ['2026-12-15T18:00:00.000Z', '2026-12-15T17:00:00.000Z', 'interval'],
    ['2026-10-01T00:00:00.000Z', '2026-10-30T00:00:00.000Z', 'interval'],
    ['2026-12-15T18:00:00+00:00', '2027-01-14T18:00:00.000Z', 'UTC'],
    ['2026-02-30T18:00:00.000Z', '2027-01-14T18:00:00.000Z', 'UTC'],
  ])('refuses invalid dates %s / %s', async (reviewedAt, expiresAt, error) => {
    await expect(prepareAdoptionRenewal([source(workspace, { reviewedAt, expiresAt })])).rejects.toThrow(error);
  });
  it('requires all lapsed governing layers and preserves their independent bounds', async () => {
    config(root, { repos: [{ path: 'project with spaces' }], workspace: { root: '.' } });
    await expect(prepareAdoptionRenewal([source()])).rejects.toThrow(`Renew every lapsed governing policy: ${getConfigPath(root)}`);
    const { appendix } = await prepareAdoptionRenewal([source(), source(root)]);
    expect(appendix.renewal.sources).toHaveLength(2);
    expect(appendix.renewal.sources.map(s => s.source.sourcePath)).toEqual([getConfigPath(workspace), getConfigPath(root)]);
  });
  it.each(['disabled', 'invalid'])('does not repair a %s policy', async kind => {
    config(workspace, { authorization: { hitl: { ...policy(), ...(kind === 'disabled' ? { enabled: false } : { force: true }) } } });
    await expect(prepareAdoptionRenewal([source()])).rejects.toThrow('disabled or invalid');
  });
  it('captures existing identical copies with spaces; never creates missing copies', async () => {
    const copyRoot = join(root, 'public copy'); mkdirSync(copyRoot);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', copyRoot);
    const copy = join(copyRoot, 'aiwg.config');
    expect((await prepareAdoptionRenewal([source()])).appendix.renewal.sources[0].source.copyPaths).toEqual([]);
    expect(existsSync(copy)).toBe(false);
    writeFileSync(copy, readFileSync(getConfigPath(workspace)), { mode: 0o600 });
    expect((await prepareAdoptionRenewal([source()])).appendix.renewal.sources[0].source.copyPaths).toEqual([copy]);
    writeFileSync(copy, '{}');
    await expect(prepareAdoptionRenewal([source()])).rejects.toThrow('copy differs');
  });
  it('refuses active shared captured sources before any publication or key access', async () => {
    const fixture = JSON.parse(readFileSync(new URL('../../fixtures/host-registry/schema/valid-all-providers.json', import.meta.url), 'utf8'));
    const project = fixture.projects[0];
    project.adminPolicy = 'grant-required';
    project.ceilingPreimages = [{ sourceId: 'shared', sourcePath: getConfigPath(workspace), digest: source().expectedPolicyDigest }];
    const paths = accountPaths(); mkdirSync(paths.security, { recursive: true, mode: 0o700 });
    writeFileSync(paths.registry, JSON.stringify(fixture), { mode: 0o600 });
    const registry = readFileSync(paths.registry), before = readFileSync(getConfigPath(workspace));
    await expect(main(argv())).rejects.toThrow('PRE_ADOPT_SHARED_POLICY_REFUSED');
    expect(readFileSync(paths.registry)).toEqual(registry);
    expect(readFileSync(getConfigPath(workspace))).toEqual(before);
    expect(existsSync(join(root, 'plan.json'))).toBe(false);
  });
  it('rejects drift, duplicates and unrelated source paths', async () => {
    await expect(prepareAdoptionRenewal([source(workspace, { expectedPolicyDigest: `sha256:${'0'.repeat(64)}` })])).rejects.toThrow('digest mismatch');
    await expect(prepareAdoptionRenewal([source(), source()])).rejects.toThrow('Duplicate');
    const other = join(root, 'unrelated'); mkdirSync(other); config(other);
    await expect(prepareAdoptionRenewal([source(), source(other)])).rejects.toThrow('not a governing policy');
  });
  it.each(['symlink', 'mode', 'duplicate-json'])('refuses unsafe %s config inputs', async kind => {
    const s = source(), file = getConfigPath(workspace);
    if (kind === 'mode') chmodSync(file, 0o666);
    if (kind === 'duplicate-json') writeFileSync(file, '{"authorization":{},"authorization":{}}');
    if (kind === 'symlink') {
      const actual = join(root, 'other.json'); writeFileSync(actual, readFileSync(file)); rmSync(file); symlinkSync(actual, file);
    }
    await expect(prepareAdoptionRenewal([s])).rejects.toBeDefined();
  });
  it('does not allow a worker boundary to publish a locator-bearing plan', async () => {
    vi.stubEnv('AIWG_ROLE_BOUNDARY', '');
    await expect(main(argv())).rejects.toThrow('ROLE_BOUNDARY_REFUSED');
    expect(existsSync(join(root, 'plan.json'))).toBe(false);
  });
  it('runs the documented fully flagged command headlessly and exclusively publishes only a public appendix', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = readFileSync(getConfigPath(workspace));
    await main(argv());
    const result = JSON.parse(log.mock.calls[0][0]);
    expect(result).toMatchObject({ schemaVersion: 'aiwg.host-key-result.v1', status: 'draft', independentCheck: false, localAuthority: false });
    const plan = readFileSync(join(root, 'plan.json'));
    expect(JSON.parse(plan.toString()).renewal.preparedAt).toBe(sampled);
    expect(result.proposal.digest).toBe(renewalDigest(plan));
    expect(readFileSync(getConfigPath(workspace))).toEqual(before);
    await expect(main(argv())).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(join(root, 'plan.json'))).toEqual(plan);
  });
  it.each([
    (args: string[]) => args.filter(v => v !== '--dry-run'),
    (args: string[]) => [...args, '--force'],
    (args: string[]) => [...args, '--reviewed-at', sampled],
    (args: string[]) => [...args, 'unexpected'],
    (args: string[]) => args.filter(v => v !== 'authorization.hitl'),
    (args: string[]) => [...args, '--value-file', '/tmp/unused'],
  ])('rejects incomplete or widening headless grammar', async change => {
    await expect(main(change(argv()))).rejects.toBeDefined();
    expect(existsSync(join(root, 'plan.json'))).toBe(false);
  });
});
