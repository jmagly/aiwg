// Exercise public qualification, resolution and approval drift with fake CLIs only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { writeExecutable } from '../../helpers/write-executable.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const exec = promisify(execFile);
describe('Nix worker qualification (#4620)', () => {
  it('reports prebuilt readiness with a blocked daemon, binds cache opt-ins and invalidates changed approvals', async () => {
    const f = await doctorWorkerCliFixture(); roots.push(f.root);
    const binary = path.join(f.root, 'fake-bin/codex');
    await writeExecutable(binary, await readFile('test/fixtures/providers/codex/nix-worker.mjs', 'utf8'));
    await writeExecutable(path.join(f.project, 'fixture-prebuilt-test'), `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== 'fixture-test') process.exit(90);
console.log('12 synthetic checks passed');
process.exit(7);
`);
    await writeFile(path.join(f.project, 'flake.nix'), '{ /* synthetic fixture */ }');
    const configFile = path.join(f.project, '.aiwg/aiwg.config');
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    config.parallelism.groups.workers.execution.launchMode = 'native-sandbox';
    const qualify = () => f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'codex', '--yes', '--json']);
    await writeFile(configFile, JSON.stringify(config));
    const baseline = await qualify();
    expect(baseline.code, baseline.stdout + baseline.stderr).toBe(0);
    expect(JSON.parse(baseline.stdout).qualification.results[0].codexSandboxChecks[0]).toMatchObject({ status: 'passed', nixRoutes: { daemon: 'unavailable-in-sandbox', prebuiltEntry: 'available-after-conductor-prebuild' },
      findings: expect.arrayContaining(['nix: daemon route unavailable-in-sandbox', expect.stringContaining('worker-nix.md')]) });
    const first = await f.resolve();
    expect(first.code, first.stdout + first.stderr).toBe(0);
    const oldInvocation = JSON.parse(first.stdout).invocation;
    const cache = path.join(f.root, '.cache/nix'); await mkdir(cache, { recursive: true });
    config.parallelism.clis.codex.extraWritableRoots = [cache];
    config.parallelism.clis.codex.nixDaemonSocket = false;
    await writeFile(configFile, JSON.stringify(config));
    expect((await f.resolve()).code).toBe(2);
    const optedIn = await qualify();
    expect(optedIn.code, optedIn.stdout + optedIn.stderr).toBe(0);
    expect(JSON.parse(optedIn.stdout).qualification.results[0].codexSandboxChecks[0].nix).toBe('unavailable-in-sandbox');
    const selected = await f.resolve();
    expect(selected.code, selected.stdout + selected.stderr).toBe(0);
    const invocation = JSON.parse(selected.stdout).invocation;
    expect(invocation.argv).toContain('--add-dir');
    expect(invocation.argv).toContain(cache);
    expect(invocation.argv).not.toContain('features.network_proxy=true');
    expect(invocation.selected.qualificationDigest).not.toBe(oldInvocation.selected.qualificationDigest);
    const run = async (executable: string, args: string[]) => {
      try { return { code: 0, ...await exec(executable, args, { cwd: f.project, env: f.env, timeout: 10_000 }) }; }
      catch (error: any) { return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
    };
    const outside = await run(path.join(f.project, 'fixture-prebuilt-test'), ['fixture-test']);
    const worker = await run(invocation.argv[0], invocation.argv.slice(1));
    expect(worker.code).toBe(7);
    expect(worker.code).toBe(outside.code);
    expect(worker.stdout).toBe(outside.stdout);
    // The safe socket opt-in can be approved while remaining ineffective on Linux.
    config.parallelism.clis.codex.nixDaemonSocket = true;
    await writeFile(configFile, JSON.stringify(config));
    expect((await f.resolve()).code).toBe(2);
    const socket = await qualify();
    expect(socket.code, socket.stdout + socket.stderr).toBe(0);
    const socketCheck = JSON.parse(socket.stdout).qualification.results[0].codexSandboxChecks[0];
    expect(socketCheck.status).toBe('passed');
    expect(socketCheck.findings).toContainEqual(expect.stringContaining('nixDaemonSocket: ineffective on this platform'));
    // Also cover a platform where the daemon probe actually succeeds.
    await writeFile(path.join(f.project, 'fixture-daemon-available'), 'synthetic');
    const available = await qualify();
    expect(available.code, available.stdout + available.stderr).toBe(0);
    const availableCheck = JSON.parse(available.stdout).qualification.results[0].codexSandboxChecks[0];
    expect(availableCheck.nixRoutes.daemon).toBe('available-in-sandbox');
    expect(availableCheck.findings.some((finding: string) => finding.includes('ineffective'))).toBe(false);
    delete config.parallelism.clis.codex.extraWritableRoots;
    delete config.parallelism.clis.codex.nixDaemonSocket;
    await writeFile(configFile, JSON.stringify(config));
    expect((await f.resolve()).code).toBe(2);
    // Readiness remains advisory; the CLI and approval still work without a flake.
    await rm(path.join(f.project, 'flake.nix'));
    const noFlake = await qualify();
    expect(noFlake.code, noFlake.stdout + noFlake.stderr).toBe(0);
    expect(JSON.parse(noFlake.stdout).qualification.results[0].codexSandboxChecks[0]).not.toHaveProperty('nix');
  }, 120_000);
});
