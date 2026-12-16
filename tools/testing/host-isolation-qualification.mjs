#!/usr/bin/env node
// Record one explicit named host run without recording usernames, home paths or sandbox output.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { hostname, type, release, version } from 'node:os';
import { isAbsolute, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { boundedSpawnSync } from '../../src/process/bounded-child-process.mjs';
import { parseArgs } from 'node:util';
import { hostRegistryAccountHarness, assertHostIsolation } from '../../test/helpers/host-registry-account-bwrap.mjs';
import { directoryIdentity } from '../../src/effects/host-registry/identity.mjs';
import { hostIsolationProbe } from './host-isolation-probe.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const command = (file, args, timeout = 10_000) => boundedSpawnSync(file, args, timeout > 30_000 ? 'long' : 'quick', { cwd: root, env: process.env, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });
const { values } = parseArgs({ options: { 'lane-id': { type: 'string' }, 'evidence-dir': { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) { console.log('Usage: node tools/testing/host-isolation-qualification.mjs --lane-id LABEL --evidence-dir ABS'); process.exit(0); }
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(values['lane-id'] ?? '') || !values['evidence-dir'] || !isAbsolute(values['evidence-dir'])) {
  console.error('HOST_ISOLATION_QUALIFICATION_REFUSED: --lane-id LABEL and --evidence-dir ABS are required'); process.exit(2);
}
const evidenceDir = resolve(values['evidence-dir']);
await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
const id = randomUUID(), startedAt = new Date().toISOString();
const record = {
  schemaVersion: 'aiwg.host-isolation-qualification.v1', runId: id, startedAt, finishedAt: startedAt,
  runnerId: values['lane-id'], hostnameHash: hash(hostname()), os: { type: type(), kernel: release(), version: version() },
  appArmor: { status: 'unknown', profileHash: null }, bwrapVersion: null,
  argvHash: null, bindListHash: null, fixture: null, assertions: null,
  lane: { exitCode: 1, passed: 0, failed: 0, pending: 0, total: 0 },
  packageVersion: JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version,
  gitCommit: null, qualificationPassed: false, failures: [],
};
const commit = command('git', ['rev-parse', 'HEAD']);
if (commit.status === 0 && /^[0-9a-f]{40,64}$/.test(commit.stdout.trim())) record.gitCommit = commit.stdout.trim();
else record.failures.push('GIT_COMMIT_UNAVAILABLE');
try {
  const profile = (await readFile('/proc/self/attr/current', 'utf8')).trim();
  record.appArmor = { status: profile === 'unconfined' ? 'unconfined' : 'confined', profileHash: hash(profile) };
} catch { record.failures.push('APPARMOR_STATUS_UNAVAILABLE'); }
let fixture;
try {
  const bwrap = await assertHostIsolation();
  const result = command(bwrap, ['--version']);
  if (result.status !== 0 || !/^bubblewrap [0-9.]+\s*$/.test(result.stdout)) throw new Error('BWRAP_VERSION_UNAVAILABLE');
  record.bwrapVersion = result.stdout.trim();
  fixture = await hostRegistryAccountHarness(root);
  const identity = directoryIdentity(fixture.work);
  record.fixture = { filesystemUuid: identity.filesystemUuid, profile: identity.filesystemProfile,
    inode: identity.inode, birthtimeNs: identity.birthtimeNs, resolution: 'resolved-host-and-asserted-sandbox' };
  const publicIdentity = JSON.stringify(identity, (key, value) => key === 'path' ? undefined : value);
  const argv = fixture.invocation(hostIsolationProbe, [publicIdentity]);
  record.argvHash = hash(JSON.stringify(argv));
  record.bindListHash = fixture.bindListHash;
  record.assertions = JSON.parse((await fixture.run(hostIsolationProbe, [publicIdentity])).stdout);
} catch (error) {
  // Never retain raw errors: they may contain usernames, home paths or backend output.
  record.failures.push(/^HOST_ISOLATION_UNAVAILABLE/.test(error.message) ? 'HOST_ISOLATION_UNAVAILABLE' : 'FIXTURE_ISOLATION_OR_IDENTITY_FAILED');
} finally { await fixture?.cleanup(); }
const reportPath = join(evidenceDir, `${id}.vitest.json`);
const lane = command(process.execPath, ['tools/testing/run-host-isolation.mjs', '--reporter=json', `--outputFile=${reportPath}`], 600_000);
record.lane.exitCode = lane.status ?? 1;
try {
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  record.lane = { exitCode: lane.status ?? 1, passed: report.numPassedTests, failed: report.numFailedTests,
    pending: report.numPendingTests, total: report.numTotalTests };
} catch { record.failures.push('LANE_COUNTS_UNAVAILABLE'); }
// Raw Vitest reports can contain absolute paths; keep only counts in the durable record.
const { rm } = await import('node:fs/promises'); await rm(reportPath, { force: true });
if (record.lane.exitCode !== 0 || !record.lane.total || record.lane.pending || record.lane.failed || record.lane.passed !== record.lane.total) record.failures.push('LANE_NOT_PASSED');
record.finishedAt = new Date().toISOString();
record.qualificationPassed = record.failures.length === 0;
const { default: Ajv } = await import('ajv/dist/2020.js');
const { default: formats } = await import('ajv-formats');
const ajv = new Ajv({ strict: true, allErrors: true }); formats(ajv);
const validate = ajv.compile(JSON.parse(await readFile(join(root, 'schemas/effects/HostIsolationQualification.v1.schema.json'), 'utf8')));
if (!validate(record)) throw new Error('HOST_ISOLATION_RECORD_INVALID');
const path = join(evidenceDir, `${id}.json`), bytes = JSON.stringify(record, null, 2) + '\n';
await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ record: path, digest: hash(bytes), lane: record.lane, qualificationPassed: record.qualificationPassed }));
process.exitCode = record.qualificationPassed ? 0 : 1;
