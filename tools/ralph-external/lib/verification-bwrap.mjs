/** Linux verifier isolation. Use only the distro path covered by Ubuntu's bwrap policy. */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { unitEnvironmentNames } from './systemd-client.mjs';
import { unavailableBackend, verificationWriteGrants } from './verification-backend.mjs';

export const VERIFIER_BWRAP = '/usr/bin/bwrap';
export const ROLE_MARKER_TARGET = '/run/aiwg-role/boundary';
export const bwrapNamespaces = (denyNetwork = true) => ['--die-with-parent', '--new-session',
  '--unshare-user', ...(denyNetwork ? ['--unshare-net'] : []), '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--cap-drop', 'ALL'];
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0');
const within = (root, value) => value === root || value.startsWith(`${root}/`);

export function roleMountPath(input) {
  if (!absolute(input)) throw new Error('invalid role bwrap path');
  const normalized = path.posix.normalize(input).replace(/\/+$/, '');
  if (!normalized) throw new Error('invalid role bwrap root path');
  return normalized;
}
const mountOrder = paths => [...new Set(paths.map(roleMountPath))].sort((a, b) => a.length - b.length);

function authorityMasks(grants, hidden) {
  const targets = new Set(hidden);
  for (const { source, target, writable } of grants) {
    for (const input of hidden) {
      if (within(input, source) || within(input, target)
        || writable && (within(source, input) || within(target, input))) throw new Error('Role grant overlaps hidden authority');
      if (within(source, input)) targets.add(target + input.slice(source.length));
    }
  }
  const masks = [];
  for (const target of mountOrder([...targets])) {
    if (masks.some(mask => within(mask.target, target))) continue;
    // Resolve the object actually visible inside the last covering bind.
    const bind = grants.findLast(grant => within(grant.target, target));
    if (bind?.writable) throw new Error('Writable role grant covers hidden authority');
    if (bind) {
      const info = lstatSync(bind.source + target.slice(bind.target.length), { throwIfNoEntry: false });
      if (!info) continue; // An absent entry cannot be created on a read-only bind.
      if (!info.isDirectory() && !info.isFile()) throw new Error('Unsupported role authority mask target');
      masks.push({ target, file: info.isFile() });
    } else masks.push({ target, file: false });
  }
  return masks;
}

/** Mount order matters: hide home/tmp first, then restore only explicit directory grants. */
export function wrapBwrapVerification(argv, { worktree, outputDir, scratch = [], cwd,
  home = homedir(), roleProfile } = {}) {
  if (!Array.isArray(argv) || !absolute(argv[0]) || argv.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new Error('bwrap verifier requires an absolute command and NUL-free argv');
  }
  if (!absolute(home) || home === '/' || ['/tmp', '/var/tmp'].includes(home) || ['/proc', '/dev', '/usr', '/bin', '/etc'].some(root => within(root, home))) {
    throw new Error('bwrap verifier requires a distinct private home directory');
  }
  if (roleProfile) {
    const workspace = cwd ?? worktree;
    if (!absolute(workspace)) throw new Error('bwrap role requires an absolute cwd');
    // Roles restore named inputs into an empty root. In particular there is no
    // host /run, home, tmp, /var or arbitrary socket-bearing directory to escape through.
    const args = [VERIFIER_BWRAP, ...bwrapNamespaces(), '--tmpfs', '/',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', home,
      '--tmpfs', workspace];
    const records = mountOrder(roleProfile.recordDirectories ?? []);
    for (const dir of records) args.push('--tmpfs', dir);
    const grants = roleProfile.grants.map(grant => ({ ...grant, source: roleMountPath(grant.source), target: roleMountPath(grant.target) }));
    for (const grant of grants) {
      args.push(grant.writable ? '--bind' : '--ro-bind', grant.source, grant.target);
    }
    for (const dir of roleProfile.directories ?? []) args.push('--dir', dir);
    for (const socket of roleProfile.sockets ?? []) args.push('--ro-bind', '/dev/null', socket);
    const masks = authorityMasks(grants, mountOrder(roleProfile.hidden ?? []));
    // Create missing mask targets before locking their record-directory parents.
    // A hidden ancestor replaces its descendants, including empty record mounts.
    for (const { target, file } of masks) {
      if (file) args.push('--ro-bind', '/dev/null', target);
      else args.push('--tmpfs', target, '--chmod', '000', target);
    }
    for (const dir of records) {
      if (!masks.some(mask => within(mask.target, dir))) args.push('--remount-ro', dir);
    }
    for (const { target, file } of masks) if (!file) args.push('--remount-ro', target);
    // A vendor may scrub its hook's environment, so the marker is also a fixed path.
    // Read-only /run keeps the decision and proxy sockets from being moved aside.
    if (roleProfile.marker) args.push('--symlink', roleProfile.marker, ROLE_MARKER_TARGET);
    args.push('--remount-ro', '/run', '--clearenv');
    for (const [name, value] of Object.entries(roleProfile.environment)) args.push('--setenv', name, value);
    args.push('--remount-ro', workspace, '--remount-ro', '/', '--chdir', workspace, '--', ...argv);
    return args;
  }
  const grants = verificationWriteGrants({ worktree, outputDir, scratch, home });
  if (!absolute(cwd ?? worktree)) throw new Error('bwrap verifier requires an absolute cwd');
  const args = [VERIFIER_BWRAP, ...bwrapNamespaces(), '--ro-bind', '/', '/',
    '--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', home, '--proc', '/proc', '--dev', '/dev'];
  // An interpreter installed under HOME must remain executable, without exposing its parent.
  // This exact read-only bind is also exercised by the probe.
  if (within(home, process.execPath)) args.push('--ro-bind', process.execPath, process.execPath);
  for (const grant of grants) args.push('--bind', grant, grant);
  args.push('--chdir', cwd ?? worktree, '--', ...argv);
  return args;
}

/** Runs as trusted probe code inside the same profile used for real verification. */
const probeScript = String.raw`
const fs = require('node:fs');
const p = JSON.parse(process.argv[1]);
const canRead = f => { try { fs.readFileSync(f); return true; } catch { return false; } };
const canWrite = f => { try { fs.writeFileSync(f, 'probe'); return true; } catch { return false; } };
const result = {
  netns: fs.readlinkSync('/proc/self/ns/net'),
  rootReadonly: fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n').some(line => {
    const fields = line.split(' '); return fields[4] === '/' && fields[5].split(',').includes('ro');
  }),
  noNewPrivileges: /^NoNewPrivs:\s+1$/m.test(fs.readFileSync('/proc/self/status', 'utf8')),
  homeHidden: !canRead(p.homeSentinel), tmpHidden: !canRead(p.tmpSentinel),
  varTmpHidden: !canRead(p.varTmpSentinel),
  scratchWrite: canWrite(p.allowed), rootWrite: canWrite(p.outside),
  tmpWrite: canWrite(p.tmpMarker), varTmpWrite: canWrite(p.varTmpMarker),
  homeWrite: canWrite(p.homeMarker), done: true,
};
process.stdout.write(JSON.stringify(result));
`;
const fields = ['netns', 'rootReadonly', 'noNewPrivileges', 'homeHidden', 'tmpHidden', 'varTmpHidden',
  'scratchWrite', 'rootWrite', 'tmpWrite', 'varTmpWrite', 'homeWrite', 'done'];

/** Strict single-record parsing: no partial, duplicate-key, ambiguous or extra stdout is trusted. */
export function parseBwrapProbe(stdout) {
  const raw = String(stdout ?? '');
  const parsed = JSON.parse(raw);
  if (!parsed || Array.isArray(parsed) || Object.keys(parsed).length !== fields.length
    || fields.some(name => name === 'netns'
      ? !/^net:\[\d+\]$/.test(parsed[name])
      : typeof parsed[name] !== 'boolean')
    || fields.some(name => (raw.match(new RegExp(`"${name}"\\s*:`, 'g')) ?? []).length !== 1)
    || parsed.done !== true) throw new Error('incomplete or ambiguous bwrap probe output');
  return parsed;
}

export function probeBwrapVerification({ spawn = spawnSync, home = homedir(),
  probeParent = process.cwd() } = {}) {
  const fixtures = [];
  const fail = reason => unavailableBackend('bwrap', reason);
  try {
    const version = spawn(VERIFIER_BWRAP, ['--version'], { encoding: 'utf8', timeout: 5000, env: { PATH: '/usr/bin:/bin' } });
    if (version.error || version.status !== 0) {
      return fail(version.error?.code === 'ENOENT' ? 'bwrap not installed at /usr/bin/bwrap (install the distro package)'
        : `bwrap unavailable at /usr/bin/bwrap: ${version.error?.message ?? version.stderr ?? version.status}`);
    }
    const hostNetns = readlinkSync('/proc/self/ns/net');
    if (!/^net:\[\d+\]$/.test(hostNetns)) return fail('could not determine host network namespace');
    // Positive host controls: all sentinel parents are writable and sentinel bytes readable here.
    const outsideRoot = mkdtempSync(path.join(realpathSync(probeParent), '.aiwg-bwrap-probe-'));
    fixtures.push(outsideRoot);
    const scratch = mkdtempSync(path.join(realpathSync(tmpdir()), 'aiwg-bwrap-scratch-'));
    fixtures.push(scratch);
    const nonce = path.basename(outsideRoot);
    const p = { home, scratch, homeSentinel: path.join(home, `${nonce}-read`),
      tmpSentinel: `/tmp/${nonce}-read`, varTmpSentinel: `/var/tmp/${nonce}-read`,
      homeMarker: path.join(home, `${nonce}-write`), tmpMarker: `/tmp/${nonce}-write`,
      varTmpMarker: `/var/tmp/${nonce}-write`, allowed: path.join(scratch, 'ok'),
      outside: path.join(outsideRoot, 'write') };
    for (const file of [p.homeSentinel, p.tmpSentinel, p.varTmpSentinel, p.outside]) {
      fixtures.push(file); writeFileSync(file, 'host control', { flag: 'wx' });
      if (readFileSync(file, 'utf8') !== 'host control') throw new Error('host sentinel unreadable');
    }
    rmSync(p.outside);
    fixtures.push(p.homeMarker, p.tmpMarker, p.varTmpMarker);
    const argv = wrapBwrapVerification([process.execPath, '-e', probeScript, JSON.stringify(p)],
      { worktree: scratch, home });
    const result = spawn(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 20000,
      env: { PATH: '/usr/bin:/bin', HOME: home }, maxBuffer: 65536 });
    if (result.error || result.status !== 0) return fail(`bwrap isolation probe failed: ${result.error?.message ?? (String(result.stderr ?? '').trim() || `exit ${result.status}`)}`);
    const observed = parseBwrapProbe(result.stdout);
    const enforced = condition => condition ? 'enforced' : 'degraded';
    const capabilities = {
      writeConfinement: enforced(observed.rootReadonly && observed.scratchWrite && existsSync(p.allowed) && !observed.rootWrite && !existsSync(p.outside)),
      homeReadIsolation: enforced(observed.homeHidden),
      tmpIsolation: enforced(observed.tmpHidden && observed.varTmpHidden && observed.tmpWrite && observed.varTmpWrite
        && !existsSync(p.tmpMarker) && !existsSync(p.varTmpMarker)),
      networkIsolation: enforced(observed.netns !== hostNetns),
      tmpWriteConfinement: enforced(!existsSync(p.tmpMarker) && !existsSync(p.varTmpMarker)),
      noNewPrivileges: enforced(observed.noNewPrivileges), arbitraryPathReadIsolation: 'degraded',
    };
    if (!observed.homeWrite || existsSync(p.homeMarker)) capabilities.homeReadIsolation = 'degraded';
    const degraded = Object.entries(capabilities).filter(([, status]) => status !== 'enforced')
      .map(([capability]) => ({ capability, reason: capability === 'arbitraryPathReadIsolation'
        ? 'read-only host paths outside home/tmp remain readable' : `bwrap did not prove ${capability}` }));
    return { backend: 'bwrap', mode: 'bwrap', reason: 'distro bwrap live probe completed', ...capabilities,
      degraded, evidence: [{ backend: 'bwrap', executable: VERIFIER_BWRAP,
        version: String(version.stdout ?? '').trim(), hostNetns, observed,
        outsideChecks: { allowedWrite: existsSync(p.allowed), rootWriteLeaked: existsSync(p.outside),
          homeWriteLeaked: existsSync(p.homeMarker), tmpWriteLeaked: existsSync(p.tmpMarker), varTmpWriteLeaked: existsSync(p.varTmpMarker) } }] };
  } catch (error) { return fail(`bwrap probe unavailable: ${error.message}`); }
  finally { for (const fixture of fixtures.reverse()) rmSync(fixture, { recursive: true, force: true }); }
}

export const bwrapVerificationBackend = { id: 'bwrap', mode: 'bwrap',
  probe: probeBwrapVerification, wrap: wrapBwrapVerification };

/** Same bootstrap-variable rejection as the systemd worker environment. */
export function bwrapVerificationEnv(env, envNames) {
  const allowed = {};
  for (const name of unitEnvironmentNames(envNames)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('invalid verifier environment name');
    if (env?.[name] !== undefined) allowed[name] = env[name];
  }
  allowed.HOME = homedir();
  allowed.TMPDIR = '/tmp';
  return allowed;
}
