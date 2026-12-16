// Credential-free manual refusal evidence; positive native qualification remains an explicit operator gate.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../_resolve-impl.mjs';
const { boundedSpawnSync } = await importImpl(import.meta.url, 'process/bounded-child-process.mjs');
import { createHash, randomUUID } from 'node:crypto';
if (process.platform !== 'darwin' || process.argv.length !== 4 || process.argv[2] !== '--disposable-account-confirmed' || !isAbsolute(process.argv[3])) {
  console.error('MACOS_QUALIFICATION_REFUSED: use the disposable-account shell entry'); process.exit(2);
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const evidence = resolve(process.argv[3]), scratch = mkdtempSync(join(tmpdir(), 'macos-signing-qualification-'));
const sha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const record = { schemaVersion: 'aiwg.macos-signing-manual-check.v1', runId: randomUUID(), startedAt: new Date().toISOString(),
  disposableAccountConfirmed: true, versions: [], phases: [], beforePublicHashes: {}, afterPublicHashes: {},
  privateReads: 0, qualificationPassed: false,
  unmetCriteria: ['Positive Keychain adoption (four subsystems), locked/cancelled/unavailable helper, APFS replacement, ACL races, crash/retry and packaged upgrade remain blocked by MACOS_SIGNING_NOT_QUALIFIED.'] };
function run(id, executable, argv, captureVersion = false) {
  const result = boundedSpawnSync(executable, argv, 'quick', { cwd: scratch, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', AIWG_NO_UPDATE_CHECK: '1' }, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 });
  const row = { id, exitCode: result.status ?? 1, signal: result.signal, outputHash: sha((result.stdout ?? '') + (result.stderr ?? '')) };
  // Version commands are fixed OS metadata operations, never credential operations.
  if (captureVersion) record.versions.push({ ...row, argv, version: ((result.stdout ?? '') + (result.stderr ?? '')).trim().slice(0, 8192) });
  else record.phases.push({ ...row, macosRefusal: /MACOS_SIGNING_NOT_QUALIFIED|Signing on macOS is not qualified yet/.test(result.stdout + result.stderr) });
  return row;
}
try {
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  // No existing account files are enumerated: all public hash inputs originate in this scratch directory.
  const workspace = join(scratch, 'workspace'); mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  const keyPath = join(scratch, 'private-key-never-created');
  const publicFile = join(workspace, '.aiwg/aiwg.config');
  writeFileSync(publicFile, JSON.stringify({ effects: { tenant: 'local', project: 'disposable', keyProvider: { type: 'file', path: keyPath } } }) + '\n', { mode: 0o600 });
  record.beforePublicHashes.config = sha(readFileSync(publicFile));
  run('macOS', '/usr/bin/sw_vers', [], true);
  run('Node', process.execPath, ['--version'], true);
  run('security', '/usr/bin/security', ['-h'], true);
  run('security-build', '/usr/bin/what', ['/usr/bin/security'], true);
  run('diskutil', '/usr/sbin/diskutil', ['version'], true);
  const cli = join(root, 'bin/aiwg.mjs');
  run('status', process.execPath, [cli, 'effect', 'keys', 'status', '--workspace', workspace, '--json']);
  run('signing-init', process.execPath, [cli, 'effect', 'keys', 'init', '--workspace', workspace, '--interactive', '--json', '--subsystem', 'custom']);
  run('unsigned-help', process.execPath, [cli, '--help']);
  run('public-verify-help', process.execPath, [cli, 'verify', '--help']);
  run('adopt-plan', process.execPath, [cli, 'effect', 'keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'disposable',
    '--expected-config-digest', record.beforePublicHashes.config, '--expected-registry-digest', 'absent', '--trust', 'none', '--dry-run', '--json',
    ...['review', 'job', 'delivery'].flatMap(s => ['--subsystem', s, '--dormant']),
    '--subsystem', 'custom', '--id', 'disposable-custom', '--kind', 'file', '--path', keyPath, '--confirm-loaded-key']);
  record.afterPublicHashes.config = sha(readFileSync(publicFile));
  record.publicHashesUnchanged = record.beforePublicHashes.config === record.afterPublicHashes.config;
  // This is an inventory of invoked commands, not an instrumented proof of future native implementation.
  record.privateReads = 'not-instrumented; no key-reading command invoked';
  record.finishedAt = new Date().toISOString();
  const target = join(evidence, `${record.runId}.json`), bytes = JSON.stringify(record, null, 2) + '\n';
  writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ record: target, digest: sha(bytes), qualificationPassed: false }));
  process.exitCode = 1; // Positive native support cannot be qualified while its release switch is false.
} finally { rmSync(scratch, { recursive: true, force: true }); }
