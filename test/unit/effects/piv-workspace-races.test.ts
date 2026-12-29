// Overlapping synthetic bootstraps exercise the workspace lease, freshness CAS and commit-refusal cleanup.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { syntheticHardwareQualification } from '../../fixtures/effects/hardware-qualification.js';
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
import { selectCandidate } from '../../../tools/security/piv/qualification-candidate.mjs';
import { hash } from '../../../tools/security/piv/qualification-evidence.mjs';
import { freshWorkspace } from '../../../tools/security/piv/qualification-account.mjs';
import { bootstrapWorkspace } from '../../../tools/security/piv/qualification-workspace.mjs';
import { withQualificationEnvironment } from '../../../src/effects/qualification-environment.js';
import * as operations from '../../../src/effects/host-registry/operation.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
async function context() {
  fixture = await pivQualificationFixture(state);
  const ctx: any = { options: fixture.options, dependencies: {}, account: { homedir: fixture.h.home },
    measured: { publicKey: fixture.f.record().publicSpkiDer }, modulePath: fixture.f.tool.path,
    report: { vectors: [] }, confirm: vi.fn(), interaction: fixture.dependencies.interaction };
  const { provider } = await selectCandidate({ ...ctx, bootstrapProjectId: 'project-synthetic' }, fixture.h.registry);
  // A different physical provider makes bootstrap's new routine source require invalidation consent.
  provider.serial = '87654321'; fixture.h.registry.providers.push(provider);
  syntheticHardwareQualification(fixture.h.security, fixture.h.registry, provider); fixture.h.save();
  return ctx;
}
const run = (ctx: any) => withQualificationEnvironment(fixture.h.home, () => bootstrapWorkspace(ctx));
it('R01 the second overlapping fresh bootstrap refuses with a stable code and the lease holder completes', async () => {
  const b = await context();
  let entered!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { entered = resolve; }), barrier = new Promise<void>(resolve => { resume = resolve; });
  b.confirm = async (_display: string, expected: string) => { expect(expected).toBe('invalidate'); entered(); await barrier; };
  const pending = run(b);
  await paused;
  const a = { ...b, report: { vectors: [] }, confirm: vi.fn() };
  try {
    await expect(run(a)).rejects.toMatchObject({ pivReason: 'PIV_WORKSPACE_BUSY' });
    expect(a.confirm).not.toHaveBeenCalled();
  } finally { resume(); }
  await pending;
  expect(existsSync(join(fixture.options.workspace, '.aiwg/aiwg.config'))).toBe(true);
  expect(existsSync(join(fixture.options.workspace, '.git/HEAD'))).toBe(true);
  const registry = (await readJevRegistry())!.registry;
  expect(registry.projects.find(p => p.workspace.path === fixture.options.workspace)!.id).toBe(b.bootstrapProjectId);
  expect(registry.projects.find(p => p.id === fixture.otherProject.id)).toEqual(fixture.otherProject);
});
it('R01 a non-cooperating writer during invalidate consent is preserved and the paused run refuses before setup', async () => {
  const a = await context(), aiwg = join(fixture.options.workspace, '.aiwg'), git = join(fixture.options.workspace, '.git');
  a.confirm = async () => { mkdirSync(aiwg, { mode: 0o700 }); mkdirSync(git, { mode: 0o700 });
    writeFileSync(join(aiwg, 'aiwg.config'), 'other run config', { mode: 0o600 });
    writeFileSync(join(git, 'HEAD'), 'other run git', { mode: 0o600 }); };
  await expect(run(a)).rejects.toMatchObject({ pivReason: 'PIV_WORKSPACE_CHANGED' });
  expect(readFileSync(join(aiwg, 'aiwg.config'), 'utf8')).toBe('other run config');
  expect(readFileSync(join(git, 'HEAD'), 'utf8')).toBe('other run git');
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual([]);
});
it('R03 a concurrently enrolled workspace with another routine retains all referenced bootstrap files', async () => {
  const ctx = await context();
  ctx.interaction = { confirm: async () => {
    const project = structuredClone(fixture.h.registry.projects[0]);
    project.workspace = directoryIdentity(fixture.options.workspace);
    project.artifactRoot = directoryIdentity(join(fixture.options.workspace, '.aiwg'));
    fixture.h.registry.projects = [project]; fixture.h.save();
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(existsSync(join(fixture.options.workspace, '.aiwg/aiwg.config'))).toBe(true);
  expect(existsSync(join(fixture.options.workspace, '.git/HEAD'))).toBe(true);
  const kept = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(kept.kept.some((row: any) => row.path === ctx.ownership.routine.path)).toBe(true);
});
it('R05 a pre-publication commit refusal cleans fresh files and preserves the original reason', async () => {
  await context();
  vi.spyOn(operations, 'commitOperation').mockRejectedValueOnce(Object.assign(new Error('PIV_TEST_COMMIT_REFUSED'), { pivReason: 'PIV_TEST_COMMIT_REFUSED' }));
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.report.unmetCriteria).toContain('PIV_TEST_COMMIT_REFUSED');
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual([]);
});

it('R01 compares a valid second ownership result with the original fresh observation', async () => {
  const a = await context(), workspace = fixture.options.workspace;
  const control = join(workspace, '.aiwg'), git = join(workspace, '.git');
  const directory = join(fixture.h.staging, 'run-concurrent');
  a.confirm = async () => {
    mkdirSync(control, { mode: 0o700 }); mkdirSync(git, { mode: 0o700 }); mkdirSync(directory, { mode: 0o700 });
    const config = Buffer.from('{}');
    writeFileSync(join(control, 'aiwg.config'), config, { mode: 0o600 });
    writeFileSync(join(git, 'HEAD'), 'concurrent git bytes', { mode: 0o600 });
    const record = { createdBy: 'aiwg-piv-qualification', workspace: directoryIdentity(workspace), projectId: a.bootstrapProjectId,
      projectScope: 'piv-qualification-concurrent', configDigest: hash(config), routine: { id: 'piv-routine-concurrent',
        path: join(fixture.h.security, 'qualification-routines/piv-routine-concurrent.key'), publicKey: a.measured.publicKey } };
    writeFileSync(join(directory, 'workspace.json'), JSON.stringify(record), { mode: 0o600 });
    expect(await freshWorkspace(fixture.options)).toMatchObject({ directory, projectId: a.bootstrapProjectId });
  };
  await expect(run(a)).rejects.toMatchObject({ pivReason: 'PIV_WORKSPACE_CHANGED' });
  expect(readFileSync(join(control, 'aiwg.config'), 'utf8')).toBe('{}');
  expect(readFileSync(join(git, 'HEAD'), 'utf8')).toBe('concurrent git bytes');
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual(['run-concurrent']);
});

it('R01 uses the existing workspace lock without requiring a 0700 account home', async () => {
  const ctx = await context(); chmodSync(fixture.h.home, 0o755);
  await run(ctx);
  expect(existsSync(join(fixture.options.workspace, '.aiwg/aiwg.config'))).toBe(true);
  expect(readdirSync(fixture.h.home).filter(name => name.startsWith('.piv-workspace-'))).toEqual([]);
});
