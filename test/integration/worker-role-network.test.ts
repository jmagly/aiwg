import { accountCliArgs, writeCliTestAccount } from '../helpers/cli-test-account.mjs';
import { installAccountSigning } from '../helpers/account-signing.js';
// Real bwrap, host sockets and numeric-only injected connectors. Never external I/O.
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, copyFile, rm, readdir, readFile, chmod } from 'node:fs/promises';
import { existsSync, readlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir, networkInterfaces, homedir } from 'node:os';
import { createServer, createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signedRoleFixture } from '../fixtures/role-bundle.js';
import { emptyConfig } from '../../src/config/aiwg-config.js';
import { payloadDigest } from '../../src/effects/identity.js';
import { prepareRoleHookSettings, readRoleHookSettings } from '../../src/roles/launch.js';
import { prepareRoleBoundary, requireRoleIsolation } from '../../tools/ralph-external/lib/worker-role-boundary.mjs';
import { openRoleDecisionChannel } from '../../tools/ralph-external/lib/worker-role-channel.mjs';
import { ROLE_PROXY_LIMITS } from '../../tools/ralph-external/lib/worker-role-proxy.mjs';
import { buildWorkerIsolationArgs } from '../../tools/ralph-external/lib/worker-isolation-args.mjs';
import { buildSystemdClientEnv, resolveSystemdRun, resolveSystemdClient } from '../../tools/ralph-external/lib/systemd-client.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workerRoleExecCommand } from '../../tools/ralph-external/lib/worker-role-exec.mjs';
import { testKeySeedHex } from '../unit/effects/helpers.js';
vi.mock('../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../tools/_resolve-impl.mjs')>();
  const modules: Record<string, () => Promise<unknown>> = {
    'roles/worker.js': () => import('../../src/roles/worker.js'), 'roles/launch.js': () => import('../../src/roles/launch.js'),
    'roles/tool-hook.js': () => import('../../src/roles/tool-hook.js'), 'serve/worker-authorization.js': () => import('../../src/serve/worker-authorization.js'),
  };
  return { ...actual, importImpl: (caller: string, name: string) => modules[name]?.() ?? actual.importImpl(caller, name) };
});
const cleanup: Array<() => unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
let unavailable = '';
try { requireRoleIsolation('network'); } catch (error) { unavailable = String(error); }
async function fixture(extra: any = {}, network = 'allow') {
  const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true); cleanup.push(f.h.cleanup);
  vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
  const config = emptyConfig(); config.effects = { tenant: 'local', project: 'example/repo' };
  await writeFile(join(f.h.dir, '.aiwg/aiwg.config'), JSON.stringify(config));
  await mkdir(join(f.h.dir, 'docs'));
  const vendor = join(f.h.dir, 'docs/vendor.mjs'); await copyFile('test/fixtures/role-network-vendor.mjs', vendor);
  const bundlePath = join(f.h.dir, 'bundle.json'), briefPath = join(f.h.dir, 'brief.md');
  await writeFile(bundlePath, JSON.stringify(f.bundle));
  const brief = '---\nallowedPaths: [docs/**]\nscopePolicy: reject\n---\nOffline'; await writeFile(briefPath, brief);
  const base: any = { provider: 'claude', cwd: f.h.dir, briefPath, briefDigest: payloadDigest(brief), finalPath: join(f.h.dir, 'final'),
    accessRole: { name: f.role.name, digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment },
    permissions: { ...f.role.permissions, network, allowedPaths: ['docs/**'] } };
  const settings = await prepareRoleHookSettings(base);
  const invocation = { ...base, argv: [process.execPath, vendor, '--settings', settings], limits: { wallSeconds: extra.deadline ?? 30 }, envNames: ['PATH','HOME'] };
  const context = { ...await readRoleHookSettings(invocation), checkScript: resolve('tools/ralph-external/lib/worker-role-boundary-check.mjs'), ...extra };
  invocation.argv.push('argument with spaces', 'literal-$()', Buffer.from(JSON.stringify(context)).toString('base64'));
  const root = await mkdtemp(join(tmpdir(), 'rn-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const boundary = { ...await prepareRoleBoundary(invocation), accountFile: writeCliTestAccount(f.h.dir, testKeySeedHex('a')) };
  return { boundary, context, root };
}
async function localServer(host: string | null, path?: string) {
  let hits = 0;
  const server = createServer(socket => { hits++; socket.on('error', () => {}); socket.on('data', bytes => socket.end(bytes)); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); path ? server.listen(path, resolve) : server.listen(0, host!, resolve); });
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { port: (server.address() as any).port, hits: () => hits };
}
async function execute(f: any, options: any = {}) {
  let stdout = '', stderr = '';
  vi.stubEnv('TMPDIR', f.root);
  const code = await workerRoleExecCommand(f.boundary.argv.slice(2), { write: (value: string) => { stderr += value; } }, {
    ...options, spawnChild: (command: string, args: string[], opts: any) => {
      const child = spawn(command, args, { ...opts, stdio: ['pipe','pipe','pipe','pipe'] });
      child.stdin.end(); child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; }); return child;
    } });
  return { code, stdout, stderr };
}
describe.skipIf(Boolean(unavailable))('private role network with host egress', () => {
  it('cannot reach host abstract, loopback or LAN sockets directly or via proxy; permits pinned global egress and refuses rebinding', async () => {
    const lan = Object.values(networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address;
    expect(lan, 'host LAN address is required for this acceptance test').toBeTruthy();
    const listener = await localServer('0.0.0.0'), abstract = `\0aiwg-role-${randomUUID()}`;
    const abstractServer = await localServer(null, abstract);
    const f = await fixture({ lan, port: listener.port, abstract, exitCode: 23 });
    let publicCalls = 0;
    const resolver = vi.fn(async (host: string) => host === 'public.example.test' && publicCalls++ === 0 ? [{ address: '93.184.216.34' }]
      : host === 'mixed.example.test' ? [{ address: '93.184.216.34' }, { address: '10.0.0.1' }] : [{ address: '10.0.0.1' }]);
    const connector = vi.fn((options: any) => { expect(options).toMatchObject({ host: '93.184.216.34', port: listener.port, family: 4 });
      return createConnection({ host: '127.0.0.1', port: listener.port }); });
    const audits: any[] = [];
    const result = await execute(f, { proxyOptions: { resolve: resolver, connect: connector, audit: (record: any) => audits.push(record) } });
    expect(result.code, result.stderr).toBe(23);
    const seen = JSON.parse(result.stdout);
    expect(seen.verified).toBe(true); expect(seen.namespace).not.toBe(readlinkSync('/proc/self/ns/net'));
    expect(seen.direct).toEqual([false, false, false]); expect(abstractServer.hits()).toBe(0);
    expect(seen.refused).toHaveLength(4); for (const reply of seen.refused) expect(reply).toContain('403');
    expect(seen.permitted).toContain('200 Connection Established\r\n\r\noffline-ping'); expect(seen.rebinding).toContain('403');
    expect(listener.hits()).toBe(1); expect(connector).toHaveBeenCalledOnce();
    expect(seen.proxySocket).toBe(true);
    expect(new Set(Object.values(seen.proxy).filter(Boolean)).size).toBe(1);
    expect(seen.proxy.NO_PROXY).toBe(''); expect(seen.proxy.no_proxy).toBe('');
    expect(seen.argv).toContain('argument with spaces'); expect(seen.argv).toContain('literal-$()');
    expect(audits).toHaveLength(5); expect(existsSync(f.boundary.argumentPath)).toBe(false); expect(await readdir(f.root)).toEqual([]);
  }, 120000);
  it('denies all egress without creating a proxy socket and warns about the model endpoint', async () => {
    const listener = await localServer('127.0.0.1');
    const f = await fixture({ port: listener.port, lan: '127.0.0.1', abstract: '\0aiwg-absent' }, 'deny');
    const result = await execute(f); expect(result.code, result.stderr).toBe(0);
    const seen = JSON.parse(result.stdout); expect(seen.proxySocket).toBe(false); expect(seen.direct).toEqual([false,false,false]);
    expect(seen.proxy).toEqual({}); expect(result.stderr).toContain('vendor model endpoint'); expect(listener.hits()).toBe(0);
    expect(existsSync(f.boundary.argumentPath)).toBe(false); expect(await readdir(f.root)).toEqual([]);
  }, 120000);
  it('deletes argument secrets before a failed start or context rejection', async () => {
    const f = await fixture(); await writeFile(f.context.briefPath, 'changed');
    const result = await execute(f); expect(result.code).toBe(1); expect(result.stderr).toContain('brief changed');
    expect(existsSync(f.boundary.argumentPath)).toBe(false); expect(await readdir(f.root)).toEqual([]);
    const g = await fixture();
    const bytes = Buffer.from((await readFile(g.boundary.argumentPath, 'utf8')).replace(`${process.execPath}\0${resolve('tools/ralph-external/lib/worker-role-network-launch.mjs')}`, '/missing-vendor'));
    await chmod(g.boundary.argumentPath, 0o600); await writeFile(g.boundary.argumentPath, bytes); g.boundary.argv[3] = payloadDigest(bytes);
    const failed = await execute(g); expect(failed.code).not.toBe(0);
    expect(existsSync(g.boundary.argumentPath)).toBe(false); expect(await readdir(g.root)).toEqual([]);
  }, 120000);
  it.each([false, true])('preserves stdin/stderr and SIGTERM termination (vendor handles=%s) and removes sockets', async handleSignal => {
    const f = await fixture({ hold: true, handleSignal });
    const child = spawn(f.boundary.argv[0], accountCliArgs(f.boundary.accountFile, f.boundary.argv.slice(2), f.boundary.argv[1]), { env: { ...process.env, TMPDIR: f.root }, stdio: ['pipe','pipe','pipe'] });
    cleanup.push(() => child.kill('SIGKILL'));
    let stdout = '', stderr = '';
    child.stderr.on('data', bytes => { stderr += bytes; });
    const closed = new Promise<any>((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
    await Promise.race([new Promise<void>(resolve => child.stdout.on('data', bytes => { stdout += bytes; if (stdout.includes('"ready":true')) resolve(); })), closed.then(status => { throw new Error(`start failed: ${JSON.stringify(status)} ${stderr}`); })]);
    child.stdin.write('stdin-preserved');
    await vi.waitFor(() => expect(stderr).toContain('stdin-preserved'));
    child.kill('SIGTERM');
    expect(await closed).toEqual(handleSignal ? { code: 37, signal: null } : { code: null, signal: 'SIGTERM' });
    expect(existsSync(f.boundary.argumentPath)).toBe(false); expect(await readdir(f.root)).toEqual([]);
  }, 120000);
  it('bounds oversized/slow proxy headers, idle tunnels, excess peers and unresolved DNS through the actual relay', async () => {
    const listener = await localServer('127.0.0.1');
    const f = await fixture({ protocol: true, port: listener.port });
    const result = await execute(f, { proxyOptions: { limits: { ...ROLE_PROXY_LIMITS, connections: 2, headerMs: 150, connectMs: 150, idleMs: 250 },
      resolve: (host: string) => host === 'stalled.example.test' ? new Promise(() => {}) : Promise.resolve([{ address: '93.184.216.34' }]),
      connect: () => createConnection({ host: '127.0.0.1', port: listener.port }), audit: () => {} } });
    expect(result.code, result.stderr).toBe(0); const seen = JSON.parse(result.stdout);
    expect(seen.oversized).toContain('431'); expect(seen.slow).toContain('408'); expect(seen.idle).toContain('200');
    expect(seen.excess.filter((reply: string) => reply.includes('408'))).toHaveLength(2); expect(seen.excess).toContain('');
    for (const reply of seen.stalled) expect(reply).toContain('504'); expect(seen.backlog).toBe('');
    expect(await readdir(f.root)).toEqual([]); expect(existsSync(f.boundary.argumentPath)).toBe(false);
  }, 120000);
  it('ends the enabled-network unit at its deadline with no remaining socket or argument file', async () => {
    const f = await fixture({ hold: true, deadline: 5 });
    const run = promisify(execFile), unit = `aiwg-role-network-deadline-${randomUUID()}`;
    const manager = { ...buildSystemdClientEnv({ envNames: [] }), XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus`, TMPDIR: f.root };
    cleanup.push(() => run(resolveSystemdClient('systemctl'), ['--user','reset-failed',unit], { env: manager, timeout: 10000 }).catch(() => {}));
    const args = buildWorkerIsolationArgs({ unit, memoryMaxGb: 1, attached: true, command: f.boundary.argv[0], args: accountCliArgs(f.boundary.accountFile, f.boundary.argv.slice(2), f.boundary.argv[1]), cwd: f.context.cwd,
      extraProperties: [...f.boundary.properties, `Environment=TMPDIR=${f.root}`], envNames: [] });
    await expect(run(resolveSystemdRun(), args.slice(1), { env: manager, timeout: 15000 })).rejects.toThrow();
    const status = await run(resolveSystemdClient('systemctl'), ['--user','show',unit,'-p','Result','-p','MainPID'], { env: manager, timeout: 10000 });
    expect(status.stdout).toContain('Result=timeout'); expect(status.stdout).toContain('MainPID=0');
    expect(await readdir(f.root)).toEqual([]); expect(existsSync(f.boundary.argumentPath)).toBe(false);
  }, 120000);
  it('reaps a SIGKILLed host parent socket directory on the next launch', async () => {
    const f = await fixture({ hold: true });
    const child = spawn(f.boundary.argv[0], accountCliArgs(f.boundary.accountFile, f.boundary.argv.slice(2), f.boundary.argv[1]), { env: { ...process.env, TMPDIR: f.root }, stdio: ['pipe','pipe','pipe'] });
    cleanup.push(() => child.kill('SIGKILL')); let stdout = '', stderr = '';
    child.stderr.on('data', bytes => { stderr += bytes; });
    const closed = new Promise<any>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    await Promise.race([new Promise<void>(resolve => child.stdout.on('data', bytes => { stdout += bytes; if (stdout.includes('"ready":true')) resolve(); })), closed.then(() => { throw new Error(stderr); })]);
    child.kill('SIGKILL'); expect((await closed).signal).toBe('SIGKILL');
    expect(existsSync(f.boundary.argumentPath)).toBe(false); expect(await readdir(f.root)).toHaveLength(1);
    vi.stubEnv('TMPDIR', f.root);
    const next = await openRoleDecisionChannel(() => ({ decision: 'deny', reason: 'offline' }));
    expect(await readdir(f.root)).toHaveLength(1); await next.close(); expect(await readdir(f.root)).toEqual([]);
  }, 120000);

});
