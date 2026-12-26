// Qualification candidate authority is process-local, exact, expiring, and unavailable to the ordinary resolver.
import { afterEach, expect, it, vi } from 'vitest';
import { withHardwareCandidate, hardwareCandidateActive, hardwareCandidateExpiresAt, hardwareBootstrapOS, hardwareQualificationLink } from '../../../src/effects/host-registry/hardware-bootstrap.js';
import { emptyRegistry } from '../../../src/effects/host-registry/operation.js';
const fixture = () => { const registry = emptyRegistry(), provider = { id: 'piv-test', kind: 'hardware', qualification: null } as any;
  registry.providers.push(provider); return { registry, provider }; };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it('refuses to open a candidate scope outside a qualification account', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => { throw new Error('HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED'); });
  const { registry, provider } = fixture(); await expect(withHardwareCandidate(registry, provider, async () => {})).rejects.toThrow('HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED');
});
it('ordinary code cannot use an unqualified candidate, and scope revokes even after a throw', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(); expect(hardwareCandidateActive(provider, registry)).toBe(false);
  await expect(withHardwareCandidate(registry, provider, async () => { expect(hardwareCandidateActive(provider, registry)).toBe(true); throw new Error('fail'); })).rejects.toThrow('fail');
  expect(hardwareCandidateActive(provider, registry)).toBe(false);
});
it.each(['kind', 'duplicate', 'absent', 'record-mismatch'])('refuses invalid bootstrap candidate %s', async mode => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture();
  if (mode === 'kind') provider.kind = 'file'; if (mode === 'qualified') provider.qualification = { digest: 'sha256:existing' }; if (mode === 'duplicate') registry.providers.push(provider);
  if (mode === 'absent') registry.providers = []; if (mode === 'record-mismatch') registry.providers[0] = { ...provider, serial: 'different' };
  await expect(withHardwareCandidate(registry, provider, async () => {})).rejects.toThrow('HARDWARE_BOOTSTRAP_CANDIDATE_REQUIRED');
});
it.each(['expired', 'provider', 'tools', 'inputs', 'providers', 'refusals', 'tombstones'])('revokes a changed candidate/resource: %s', async mode => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture();
  await withHardwareCandidate(registry, provider, async () => {
    if (mode === 'expired') { vi.useFakeTimers(); vi.setSystemTime(Date.now() + 3600001); }
    if (mode === 'provider') provider.serial = '999';
    if (mode === 'tools') registry.tools.push({ id: 'changed' } as any);
    if (mode === 'inputs') registry.credentialInputs.push({ id: 'changed' } as any);
    if (mode === 'providers') registry.providers.push({ id: 'changed' } as any);
    if (mode === 'refusals') registry.jevRefusals.push({ kind: 'changed' } as any);
    if (mode === 'tombstones') registry.tombstones.push({ id: 'changed' } as any);
    expect(() => hardwareCandidateActive(provider, registry)).toThrow('HARDWARE_BOOTSTRAP_CHANGED');
  });
});
it('descendant async callbacks cannot retain an ended scope', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(); let check: Promise<boolean>;
  let resume!: () => void; const barrier = new Promise<void>(resolve => { resume = resolve; });
  await withHardwareCandidate(registry, provider, async () => { check = (async () => { await barrier; return hardwareCandidateActive(provider, registry); })(); });
  resume(); await expect(check!).rejects.toThrow('HARDWARE_BOOTSTRAP_CHANGED');
});

it.each(['old-kind', 'new-kind', 'old-qualified', 'new-unqualified', 'changed-key', 'outside-scope', 'exact-link'])('qualification-only attachment guard %s', async mode => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(), next = { ...provider, qualification: { digest: 'sha256:accepted' } };
  if (mode === 'outside-scope') { expect(hardwareQualificationLink(provider, next, registry)).toBe(false); return; }
  await withHardwareCandidate(registry, provider, async () => {
    const old = { ...provider };
    if (mode === 'old-kind') old.kind = 'file'; if (mode === 'new-kind') next.kind = 'file';
    if (mode === 'old-qualified') old.qualification = { digest: 'old' }; if (mode === 'new-unqualified') next.qualification = null;
    if (mode === 'changed-key') next.publicSpkiDer = 'different';
    expect(hardwareQualificationLink(old, next, registry)).toBe(mode === 'exact-link');
  });
});

it('reports the candidate expiry only inside an open scope, without extending it', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(); expect(hardwareCandidateExpiresAt()).toBeNull();
  const opened = Date.now();
  await withHardwareCandidate(registry, provider, async () => {
    const expires = hardwareCandidateExpiresAt()!;
    expect(expires - opened).toBeGreaterThanOrEqual(3_600_000 - 1000); expect(expires - opened).toBeLessThanOrEqual(3_600_000 + 1000);
    expect(hardwareCandidateExpiresAt()).toBe(expires);
  });
  expect(hardwareCandidateExpiresAt()).toBeNull();
});

it('a concurrent async context outside the candidate scope cannot use it', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture();
  let entered!: () => void, release!: () => void;
  const inside = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const work = withHardwareCandidate(registry, provider, async () => {
    entered(); await barrier; expect(hardwareCandidateActive(provider, registry)).toBe(true);
  });
  await inside; expect(hardwareCandidateActive(provider, registry)).toBe(false);
  release(); await work;
});

it('the candidate window includes time spent bootstrapping the workspace', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(), started = Date.now() - 600_000;
  await withHardwareCandidate(registry, provider, async () => {
    expect(hardwareCandidateExpiresAt()).toBe(started + 3_600_000);
  }, started);
});
it.each([NaN, Infinity, 0])('invalid candidate start %s cannot disable expiry', async started => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture();
  await expect(withHardwareCandidate(registry, provider, async () => {}, started)).rejects.toThrow('HARDWARE_BOOTSTRAP_CHANGED');
});

it('requalification scopes the same qualified provider, and a replacement reference must verify its evidence', async () => {
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const { registry, provider } = fixture(); provider.qualification = { digest: 'sha256:old' };
  registry.projects = [{ id: 'production', routine: {}, approvals: [{ providerRef: provider.id }], retiredApprovals: [] }] as any;
  await withHardwareCandidate(registry, provider, async () => {
    expect(hardwareCandidateActive(provider, registry)).toBe(true);
    const next = { ...provider, qualification: { digest: 'sha256:new' } };
    expect(hardwareQualificationLink(provider, next, registry)).toBe(true);
    expect(hardwareCandidateActive(next, registry)).toBe(false);
  });
});
