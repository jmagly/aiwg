/** Offline backend tests: no host tools, network calls or real user settings. */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { bwrapVerificationEnv, parseBwrapProbe, probeBwrapVerification, wrapBwrapVerification } from '../../../tools/ralph-external/lib/verification-bwrap.mjs';
import { missingRequiredCapabilities, probeVerificationIsolationCapabilities, resetVerificationIsolationCapabilityCache, runConfinedCheck, verificationBackendsForPlatform } from '../../../tools/ralph-external/lib/verification-isolation.mjs';

import { systemdClientFixture } from '../../fixtures/systemd-client.js';
import { cleanupVerificationProbeFiles } from '../../fixtures/verification-probe-files.js';

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const { verificationProbeFiles } = await import('../../fixtures/verification-probe-files.js');
  return { ...actual, ...verificationProbeFiles(actual) };
});
afterAll(cleanupVerificationProbeFiles);

const roots: string[] = [];
function root() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aiwg-backend-test-')));
  roots.push(dir); return dir;
}
afterEach(() => { resetVerificationIsolationCapabilityCache(); vi.unstubAllEnvs(); for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const complete = () => ({ netns: readlinkSync('/proc/self/ns/net') === 'net:[123]' ? 'net:[124]' : 'net:[123]',
  rootReadonly: true, noNewPrivileges: true, homeHidden: true, tmpHidden: true, varTmpHidden: true,
  scratchWrite: true, rootWrite: false, tmpWrite: true, varTmpWrite: true, homeWrite: true, done: true });
function fakeBwrap({ change = (_p: any, _observed: any) => {}, status = 0, error = undefined as any,
  output = undefined as string | undefined, allowedWrite = true } = {}) {
  return vi.fn((cmd: string, args: string[], options?: any) => {
    if (cmd !== '/usr/bin/bwrap') return { status: 1, stdout: '', stderr: 'systemd unavailable' };
    if (args[0] === '--version') return { status: 0, stdout: 'bubblewrap fixture' };
    if (!args.includes('-e')) return { status: 0, stdout: 'check', stderr: '', options };
    const p = JSON.parse(args.at(-1)!);
    if (allowedWrite) writeFileSync(p.allowed, 'positive control');
    const observed = complete(); change(p, observed);
    return { status, error, stdout: output ?? JSON.stringify(observed), stderr: 'fixture diagnostic' };
  });
}

describe.skipIf(process.platform !== 'linux')('bwrap probe and backend selection (injected spawn)', () => {
  it('falls back to systemd only after all required capabilities are proven', () => {
    const client = systemdClientFixture(); roots.push(client.root); vi.stubEnv('PATH', client.root);
    const spawn = vi.fn((cmd: string, args: string[]) => {
      if (cmd === '/usr/bin/bwrap') return { status: null, error: { code: 'ENOENT' } };
      if (cmd === 'readlink') return { status: 0, stdout: 'net:[222]' };
      if (args.includes('--version') || args.includes('Version')) return { status: 0, stdout: '259' };
      const grant = args.find(arg => arg.startsWith('ReadWritePaths='))!.slice('ReadWritePaths='.length);
      writeFileSync(path.join(grant, 'ok'), 'outside positive control');
      return { status: 0, stdout: `ROOTRO:1\nHOMEHIDDEN:1\nTMPMARKWRITE:0\nNONEWPRIVS:1\nNETNS:net:[111]\nHOMECOUNT:0\nTMPMARK:/tmp/aiwg-verify-fixture-never-created\nSCRATCHWRITE:0\nTMPWRITE:1\nVARTMPWRITE:1\nHOMEWRITE:1\nDONE:1` };
    });
    const result = probeVerificationIsolationCapabilities({ spawn, platform: 'linux' });
    expect(result.backend).toBe('systemd'); expect(result.mode).toBe('systemd-unit');
    expect(result.rejectedBackends[0].reason).toMatch(/bwrap not installed/);
    expect(result.evidence[0].outsideChecks.allowedWrite).toBe(true);
  });
  it('prefers only /usr/bin/bwrap, records positive outside checks and caches by spawn identity', () => {
    const spawn = fakeBwrap();
    const result = probeVerificationIsolationCapabilities({ spawn, platform: 'linux', force: true });
    expect(result.backend).toBe('bwrap'); expect(result.selectedBackend).toBe('bwrap');
    expect(missingRequiredCapabilities(result)).toEqual([]);
    expect(result.evidence[0].outsideChecks).toMatchObject({ allowedWrite: true, rootWriteLeaked: false });
    const calls = spawn.mock.calls.length;
    expect(probeVerificationIsolationCapabilities({ spawn, platform: 'linux' })).toBe(result);
    expect(spawn).toHaveBeenCalledTimes(calls);
    const other = fakeBwrap({ status: 1 });
    expect(probeVerificationIsolationCapabilities({ spawn: other, platform: 'linux' }).backend).toBeNull();
    expect(other).toHaveBeenCalled();
  });
  it.each(['homeHidden', 'tmpHidden', 'varTmpHidden', 'tmpWrite', 'homeWrite', 'rootReadonly', 'scratchWrite', 'noNewPrivileges'])('refuses a missing %s guarantee and records alternative rejection', field => {
    const spawn = fakeBwrap({ change: (_p, observed) => { observed[field] = false; } });
    const result = runConfinedCheck({ command: '/bin/true', worktreeRootReal: root(), spawn, platform: 'linux' });
    expect(result.error?.code).toBe('ISOLATION_UNAVAILABLE');
    expect(result.isolation.rejectedBackends.map((item: any) => item.backend)).toEqual(['bwrap', 'systemd']);
    expect(spawn.mock.calls.every(([, args]) => args.includes('-e') || args[0] === '--version')).toBe(true);
  });
  it('refuses unchanged network namespace', () => {
    const spawn = fakeBwrap({ change: (_p, observed) => { observed.netns = readlinkSync('/proc/self/ns/net'); } });
    expect(probeVerificationIsolationCapabilities({ spawn, platform: 'linux' }).networkIsolation).toBe('degraded');
  });
  it.each(['outside', 'tmpMarker', 'varTmpMarker', 'homeMarker'])('checks %s leaks outside the sandbox', field => {
    const spawn = fakeBwrap({ change: (p) => writeFileSync(p[field], 'leaked') });
    const result = probeBwrapVerification({ spawn });
    expect(missingRequiredCapabilities(result).length).toBeGreaterThan(0);
  });
  it('does not trust a self-reported allowed write that never landed', () => {
    expect(probeBwrapVerification({ spawn: fakeBwrap({ allowedWrite: false }) }).writeConfinement).toBe('degraded');
  });
  it.each([{ status: 7 }, { status: null, error: { code: 'ETIMEDOUT', message: 'timeout' } }, { output: '{"done":true}' }])('fails closed on failed/partial probes and retries: %j', scenario => {
    const spawn = fakeBwrap(scenario as any);
    expect(probeVerificationIsolationCapabilities({ spawn, platform: 'linux' }).backend).toBeNull();
    const calls = spawn.mock.calls.length;
    expect(probeVerificationIsolationCapabilities({ spawn, platform: 'linux' }).backend).toBeNull();
    expect(spawn.mock.calls.length).toBeGreaterThan(calls);
  });
  it('reports the exact missing distro binary, without looking on caller PATH', () => {
    const spawn = vi.fn(() => ({ status: null, error: { code: 'ENOENT', message: 'not found' } }));
    const result = probeBwrapVerification({ spawn });
    expect(result.reason).toMatch(/bwrap not installed at \/usr\/bin\/bwrap/);
    expect(spawn).toHaveBeenCalledOnce();
  });
  it('contains thrown spawn failures and refuses unsupported fixture parents', () => {
    expect(probeBwrapVerification({ spawn: () => { throw new Error('spawn unavailable'); } }).reason).toMatch(/spawn unavailable/);
    expect(probeBwrapVerification({ spawn: fakeBwrap(), probeParent: '/does-not-exist' }).mode).toBe('degraded');
  });
  it('launches through the same bwrap profile with a strict environment', () => {
    const worktree = root(), outputDir = root();
    const spawn = fakeBwrap();
    const result = runConfinedCheck({ command: '/bin/true', worktreeRootReal: worktree, outputDirReal: outputDir,
      spawn, env: { PATH: '/usr/bin', HOME: '/caller/home', SECRET: 'not forwarded', NODE_OPTIONS: 'poison' }, platform: 'linux' });
    expect(result.status).toBe(0);
    const [cmd, args, options] = spawn.mock.calls.at(-1)!;
    expect(cmd).toBe('/usr/bin/bwrap');
    expect(args).toContain(worktree); expect(args).toContain(outputDir);
    expect(options.env).toEqual({ PATH: '/usr/bin', HOME: homedir(), TMPDIR: '/tmp' });
    expect(args.slice(-2)).toEqual(['--', '/bin/true']);
  });
  it('refuses invalid grants even after a successful probe', () => {
    expect(runConfinedCheck({ command: '/bin/true', worktreeRootReal: '/', spawn: fakeBwrap(), platform: 'linux' }).error?.code).toBe('ISOLATION_UNAVAILABLE');
  });
});

describe('strict probe parsing', () => {
  const data = { netns: 'net:[123]', rootReadonly: true, noNewPrivileges: true, homeHidden: true,
    tmpHidden: true, varTmpHidden: true, scratchWrite: true, rootWrite: false, tmpWrite: true,
    varTmpWrite: true, homeWrite: true, done: true };
  it('accepts exactly one complete record', () => { expect(parseBwrapProbe(JSON.stringify(data))).toEqual(data); });
  it.each(['', '{}', 'null', '[]', '{"done":true,"done":true}', JSON.stringify({ ...data, done: false }),
    JSON.stringify({ ...data, netns: '' }), JSON.stringify({ ...data, homeHidden: 'true' }),
    JSON.stringify(data).replace('"done":true', '"done":true,"done":true'), JSON.stringify(data) + '\nnoise'])('rejects ambiguous output %s', stdout => {
    expect(() => parseBwrapProbe(stdout)).toThrow();
  });
});

describe('portable fail-closed behavior (unqualified platforms)', () => {
  it.each([['darwin', /macOS.*Seatbelt/], ['win32', /Windows.*AppContainer.*WSL2/], ['freebsd', /unsupported platform freebsd/]])('fails closed on %s without executing a check', (platform, reason) => {
    const spawn = vi.fn(() => { throw new Error('must not launch'); });
    const result = probeVerificationIsolationCapabilities({ platform: platform as string, spawn });
    expect(result.backend).toBeNull(); expect(result.reason).toMatch(reason as RegExp);
    expect(result.rejectedBackends).toHaveLength(1);
    expect(runConfinedCheck({ command: '/bin/true', platform: platform as string, spawn, allowDegradedIsolation: true } as any).error?.code).toBe('ISOLATION_UNAVAILABLE');
    expect(spawn).not.toHaveBeenCalled();
    expect(() => verificationBackendsForPlatform(platform as string)[0].wrap([], {} as any)).toThrow();
  });
});

describe('mount and environment contract', () => {
  it('restores only explicit grants after private mounts, with argv boundaries intact', () => {
    const home = root(), worktree = path.join(home, "worker space'"), outputDir = root(), scratch = root(); mkdirSync(worktree);
    const argv = wrapBwrapVerification(['/bin/echo', 'a b', "x'y"], { worktree, outputDir, scratch: [scratch], home });
    expect(argv.slice(-4)).toEqual(['--', '/bin/echo', 'a b', "x'y"]);
    expect(argv.indexOf('--bind')).toBeGreaterThan(argv.indexOf('--tmpfs'));
    const binds = argv.flatMap((arg, index) => arg === '--bind' ? [argv.slice(index + 1, index + 3)] : []);
    expect(binds).toEqual([[worktree, worktree], [outputDir, outputDir], [scratch, scratch]]);
    const lastPrivateMount = argv.lastIndexOf('--tmpfs');
    expect(argv.indexOf('--bind')).toBeGreaterThan(lastPrivateMount);
    expect(argv).toContain('--unshare-net'); expect(argv.slice(argv.indexOf('--ro-bind'), argv.indexOf('--ro-bind') + 3)).toEqual(['--ro-bind', '/', '/']);
  });
  it.each(['/', '/tmp', '/proc', '/usr', 'relative'])('refuses unsafe home %s', home => {
    expect(() => wrapBwrapVerification(['/bin/true'], { home, worktree: root() })).toThrow();
  });
  it('refuses unsafe argv, cwd, grants and bootstrap variables', () => {
    const worktree = root();
    expect(() => wrapBwrapVerification(['relative'], { worktree })).toThrow();
    expect(() => wrapBwrapVerification(['/bin/true', '\0'], { worktree })).toThrow();
    expect(() => wrapBwrapVerification(['/bin/true'], { worktree, cwd: 'relative' })).toThrow();
    expect(() => wrapBwrapVerification(['/bin/true'], { worktree: '/' })).toThrow();
    expect(() => bwrapVerificationEnv({ NODE_OPTIONS: 'poison' }, ['NODE_OPTIONS'])).toThrow();
    expect(() => bwrapVerificationEnv({}, ['invalid-name'])).toThrow();
    expect(bwrapVerificationEnv({ SECRET: 'hidden' }, ['PATH'])).not.toHaveProperty('SECRET');
  });
});
