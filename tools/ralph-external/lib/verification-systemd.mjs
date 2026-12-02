import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildWorkerIsolationArgs,
  detectWorkerIsolation,
  resolveManagerEnvNames,
} from './worker-isolation.mjs';
import { verificationWriteGrants } from './verification-backend.mjs';
import { buildSystemdClientEnv, resolveSystemdRun } from './systemd-client.mjs';

const shellQuote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
let cachedCapabilities;

export function resetSystemdVerificationCache() {
  cachedCapabilities = undefined;
}

const CAPABILITY_CACHE_TTL_MS = 5 * 60 * 1000;

const PROBE_PROFILE_KEY = [
  'NoNewPrivileges=yes', 'ProtectHome=tmpfs', 'PrivateTmp=yes',
  'PrivateUsers=yes', 'PrivateNetwork=yes', 'ReadOnlyPaths=/', 'ReadWritePaths=<scratch>',
].join('|');

function runProbeUnit({ spawn, argv }) {
  return spawn(resolveSystemdRun(), argv.slice(1), { encoding: 'utf8', timeout: 20000, env: buildSystemdClientEnv({ envNames: [] }) });
}

function fullyDegradedResult(reason) {
  return {
    mode: 'systemd-unit',
    reason,
    evidence: [{ backend: 'systemd', reason }],
    writeConfinement: 'degraded',
    tmpWriteConfinement: 'degraded',
    noNewPrivileges: 'degraded',
    homeReadIsolation: 'degraded',
    tmpIsolation: 'degraded',
    networkIsolation: 'degraded',
    arbitraryPathReadIsolation: 'degraded',
    degraded: [{ capability: 'probe', reason }],
  };
}

const PROBE_REQUIRED_FIELDS = [
  'NONEWPRIVS', 'NETNS', 'HOMECOUNT', 'TMPMARK',
  'SCRATCHWRITE', 'TMPWRITE', 'VARTMPWRITE', 'HOMEWRITE', 'DONE',
  'ROOTRO', 'HOMEHIDDEN', 'TMPMARKWRITE',
];

export function probeSystemdVerificationCapabilities({ spawn = spawnSync, force = false } = {}) {
  if (cachedCapabilities && !force) {
    const fresh = Date.now() - cachedCapabilities._probedAt < CAPABILITY_CACHE_TTL_MS;
    const sameProfile = cachedCapabilities._profileKey === PROBE_PROFILE_KEY;
    if (fresh && sameProfile) return cachedCapabilities;
    cachedCapabilities = undefined;
  }

  const detected = detectWorkerIsolation({ spawn });
  if (detected.mode !== 'systemd-unit') {
    const result = {
      mode: 'degraded',
      reason: detected.reason,
      evidence: [{ backend: 'systemd', reason: detected.reason }],
      writeConfinement: 'degraded',
      tmpWriteConfinement: 'degraded',
      noNewPrivileges: 'degraded',
      homeReadIsolation: 'degraded',
      tmpIsolation: 'degraded',
      networkIsolation: 'degraded',
      arbitraryPathReadIsolation: 'degraded',
      degraded: [{ capability: 'systemd-unit', reason: detected.reason }],
    };
    cachedCapabilities = { ...result, _probedAt: Date.now(), _profileKey: PROBE_PROFILE_KEY };
    return cachedCapabilities;
  }

  let hostNetNs;
  try {
    hostNetNs = spawn('readlink', ['/proc/self/ns/net'], { encoding: 'utf8', timeout: 5000 });
  } catch (error) {
    return fullyDegradedResult(`could not determine this host's own network namespace: ${error.message}`);
  }
  if (hostNetNs.error || hostNetNs.status !== 0) {
    return fullyDegradedResult(`could not determine this host's own network namespace: ${hostNetNs.error?.message ?? `readlink exited ${hostNetNs.status}`}`);
  }
  const hostNetNsId = String(hostNetNs.stdout ?? '').trim();
  if (!/^net:\[\d+\]$/.test(hostNetNsId)) {
    return fullyDegradedResult('host network namespace lookup returned no output');
  }

  const probeNonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const scratchDir = mkdtempSync(path.join(tmpdir(), 'aiwg-verify-probe-scratch-'));
  const escapeOutsideScratchButInTmp = path.join(tmpdir(), `aiwg-verify-probe-tmp-escape-${probeNonce}`);
  const escapeInVarTmp = path.join('/var/tmp', `aiwg-verify-probe-vartmp-escape-${probeNonce}`);
  const escapeInHome = path.join(homedir(), `.aiwg-verify-probe-home-escape-${probeNonce}`);
  rmSync(escapeOutsideScratchButInTmp, { force: true });
  rmSync(escapeInVarTmp, { force: true });
  rmSync(escapeInHome, { force: true });

  const homeSentinel = path.join(homedir(), `.aiwg-verify-probe-read-${probeNonce}`);
  writeFileSync(homeSentinel, 'positive home-read control', { flag: 'wx' });
  if (readFileSync(homeSentinel, 'utf8') !== 'positive home-read control') throw new Error('systemd host home-read control failed');

  const cleanupScratchFixtures = () => {
    try { rmSync(homeSentinel, { force: true }); } catch { /* best effort */ }
    try { rmSync(scratchDir, { recursive: true, force: true }); } catch { /* best effort */ }
    try { rmSync(escapeOutsideScratchButInTmp, { force: true }); } catch { /* best effort */ }
    try { rmSync(escapeInVarTmp, { force: true }); } catch { /* best effort */ }
    try { rmSync(escapeInHome, { force: true }); } catch { /* best effort */ }
  };

  const unit = `aiwg-verify-isolation-probe-${probeNonce}`;
  const argv = ['systemd-run', '--user', '--pipe', '--wait', '--quiet', `--unit=${unit}`,
    '-p', 'NoNewPrivileges=yes', '-p', 'ProtectHome=tmpfs', '-p', 'PrivateTmp=yes',
    '-p', 'PrivateUsers=yes', '-p', 'PrivateNetwork=yes',
    '-p', 'ReadOnlyPaths=/', '-p', `BindPaths=${scratchDir}`, '-p', `ReadWritePaths=${scratchDir}`,
    '--', '/bin/sh', '-c',
    'echo NONEWPRIVS:$(grep -c "NoNewPrivs:\\s1" /proc/self/status);' +
    'echo NETNS:$(readlink /proc/self/ns/net);' +
    `test -r ${shellQuote(homeSentinel)}; echo HOMEHIDDEN:$?;` +
    "awk '$5 == \"/\" { n=split($6,a,\",\"); for(i=1;i<=n;i++) if(a[i]==\"ro\") found=1 } END { print \"ROOTRO:\" (found ? 1 : 0) }' /proc/self/mountinfo;" +
    'echo HOMECOUNT:$(ls -A "$HOME" 2>/dev/null | wc -l);' +
    'MARK=/tmp/aiwg-verify-probe-$$; echo x > "$MARK" 2>/dev/null; echo TMPMARKWRITE:$?; echo TMPMARK:$MARK;' +
    `(echo x > ${shellQuote(path.join(scratchDir, "ok"))}) 2>/dev/null; echo SCRATCHWRITE:$?;` +
    `(echo x > ${shellQuote(escapeOutsideScratchButInTmp)}) 2>/dev/null; echo TMPWRITE:$?;` +
    `(echo x > ${shellQuote(escapeInVarTmp)}) 2>/dev/null; echo VARTMPWRITE:$?;` +
    `(echo x > ${shellQuote(escapeInHome)}) 2>/dev/null; echo HOMEWRITE:$?;` +
    'echo DONE:1'];

  let result;
  try {
    result = runProbeUnit({ spawn, argv });
  } catch (error) {
    cleanupScratchFixtures();
    return fullyDegradedResult(`probe unit could not be spawned: ${error.message}`);
  }
  if (result.error || result.status !== 0) {
    cleanupScratchFixtures();
    const reason = result.error
      ? `probe unit failed to run: ${result.error.code ?? result.error.message}`
      : `probe unit exited ${result.status}`;
    return fullyDegradedResult(reason);
  }

  const stdout = String(result.stdout ?? '');
  const fields = {};
  let duplicate = false;
  for (const line of stdout.split('\n')) {
    const index = line.indexOf(':');
    if (index === -1) continue;
    const name = line.slice(0, index);
    if (Object.hasOwn(fields, name)) duplicate = true;
    fields[name] = line.slice(index + 1);
  }

  const missingFields = PROBE_REQUIRED_FIELDS.filter(name => fields[name] === undefined);
  if (missingFields.length > 0) {
    cleanupScratchFixtures();
    return fullyDegradedResult(`probe output incomplete (missing: ${missingFields.join(', ')}); refusing to trust a partial probe`);
  }

  const numericFields = ['NONEWPRIVS', 'HOMECOUNT', 'SCRATCHWRITE', 'TMPWRITE', 'VARTMPWRITE', 'HOMEWRITE', 'ROOTRO', 'HOMEHIDDEN', 'TMPMARKWRITE'];
  if (duplicate || fields.DONE !== '1' || !/^net:\[\d+\]$/.test(fields.NETNS)
    || numericFields.some(name => !/^\d+$/.test(fields[name]))
    || !fields.TMPMARK.startsWith('/tmp/') || path.normalize(fields.TMPMARK) !== fields.TMPMARK) {
    cleanupScratchFixtures();
    return fullyDegradedResult('probe output has malformed or ambiguous fields');
  }

  const degraded = [];
  const noNewPrivileges = fields.NONEWPRIVS === '1' ? 'enforced' : 'degraded';
  if (noNewPrivileges === 'degraded') degraded.push({ capability: 'noNewPrivileges', reason: 'NoNewPrivs was not set to 1 inside the probe unit' });

  const networkIsolation = fields.NETNS !== hostNetNsId ? 'enforced' : 'degraded';
  if (networkIsolation === 'degraded') degraded.push({ capability: 'networkIsolation', reason: `PrivateNetwork=yes did not change the net namespace (host: ${hostNetNsId}, probe: ${fields.NETNS}); this host's AppArmor policy denies the CAP_SYS_ADMIN unprivileged-userns needs to create one` });

  const homeCount = Number(fields.HOMECOUNT);
  const homeReadIsolation = Number.isFinite(homeCount) && homeCount === 0 && fields.HOMEHIDDEN === '1' ? 'enforced' : 'degraded';
  if (homeReadIsolation === 'degraded') degraded.push({ capability: 'homeReadIsolation', reason: `ProtectHome=tmpfs did not hide $HOME (still ${fields.HOMECOUNT ?? 'unknown'} entries visible); same AppArmor unprivileged-userns restriction` });

  const tmpMarkerPath = fields.TMPMARK;
  const tmpMarkerLeaked = existsSync(tmpMarkerPath);
  const tmpIsolation = !tmpMarkerLeaked && fields.TMPMARKWRITE === '0' ? 'enforced' : 'degraded';
  if (tmpMarkerLeaked) {
    degraded.push({ capability: 'tmpIsolation', reason: 'PrivateTmp=yes did not isolate /tmp: the probe\'s own tmp marker was visible on the real host /tmp after the unit exited' });
    try { rmSync(tmpMarkerPath, { force: true }); } catch { /* best effort cleanup of the leaked marker */ }
  }

  const arbitraryPathReadIsolation = 'degraded';
  degraded.push({ capability: 'arbitraryPathReadIsolation', reason: 'the verification profile does not confine reads to the worktree and output directory: ProtectHome/PrivateTmp hide only home and temporary paths, and ReadOnlyPaths=/ prevents writes but leaves other readable host paths accessible' });

  const scratchWriteLanded = existsSync(path.join(scratchDir, 'ok'));
  const homeWriteLeaked = existsSync(escapeInHome);
  const writeConfinement = (fields.ROOTRO === '1' && scratchWriteLanded && fields.SCRATCHWRITE === '0' && !homeWriteLeaked) ? 'enforced' : 'degraded';
  if (!scratchWriteLanded) degraded.push({ capability: 'writeConfinement', reason: 'the ReadWritePaths= allow-list itself did not work: the write inside the granted scratch directory was not observed to land (checked from outside the unit)' });
  if (homeWriteLeaked) degraded.push({ capability: 'writeConfinement', reason: 'ReadOnlyPaths=/ did not block a write to an ordinary path outside the allow-list ($HOME): the sentinel was observed to exist after the unit exited' });

  const tmpWriteLeaked = existsSync(escapeOutsideScratchButInTmp);
  const varTmpWriteLeaked = existsSync(escapeInVarTmp);
  const tmpWriteConfinement = (!tmpWriteLeaked && !varTmpWriteLeaked) ? 'enforced' : 'degraded';
  if (tmpWriteLeaked) degraded.push({ capability: 'tmpWriteConfinement', reason: '/tmp is writable outside the designated worktree/output-directory allow-list regardless of ReadOnlyPaths=/ (systemd exempts /tmp from path-based confinement unless PrivateTmp= is actually functioning, which it is not on this host)' });
  if (varTmpWriteLeaked) degraded.push({ capability: 'tmpWriteConfinement', reason: '/var/tmp is writable outside the designated worktree/output-directory allow-list, for the same reason as /tmp' });

  const evidence = [{ backend: 'systemd', hostNetns: hostNetNsId, observed: fields,
    outsideChecks: { allowedWrite: scratchWriteLanded, homeWriteLeaked, tmpWriteLeaked, varTmpWriteLeaked, tmpMarkerLeaked } }];
  cleanupScratchFixtures();

  cachedCapabilities = {
    mode: 'systemd-unit',
    reason: detected.reason,
    evidence,
    writeConfinement,
    tmpWriteConfinement,
    noNewPrivileges,
    homeReadIsolation,
    tmpIsolation,
    networkIsolation,
    arbitraryPathReadIsolation,
    degraded,
    _probedAt: Date.now(),
    _profileKey: PROBE_PROFILE_KEY,
  };
  return cachedCapabilities;
}

export function buildVerificationExtraProperties({ worktreeRootReal, outputDirReal, readWritePaths = [], capabilities } = {}) {
  if (typeof worktreeRootReal !== 'string' || worktreeRootReal.length === 0) {
    throw new Error('buildVerificationExtraProperties requires worktreeRootReal');
  }
  if (!capabilities || typeof capabilities !== 'object') {
    throw new Error('buildVerificationExtraProperties requires the live-probed capabilities, so a launch only requests what this host actually proved');
  }
  const properties = ['NoNewPrivileges=yes', 'PrivateUsers=yes'];
  if (capabilities.writeConfinement === 'enforced') {
    properties.push('ReadOnlyPaths=/');
    for (const granted of [worktreeRootReal, outputDirReal, ...readWritePaths].filter(Boolean)) {
      properties.push(`BindPaths=${granted}`, `ReadWritePaths=${granted}`);
    }
  }
  if (capabilities.homeReadIsolation === 'enforced') properties.push('ProtectHome=tmpfs');
  if (capabilities.tmpIsolation === 'enforced') properties.push('PrivateTmp=yes');
  if (capabilities.networkIsolation === 'enforced') properties.push('PrivateNetwork=yes');
  return properties;
}


/** systemd implementation of probe()/wrap(); profile and environment rules are shared with workers. */
export const systemdVerificationBackend = {
  id: 'systemd', mode: 'systemd-unit',
  probe: probeSystemdVerificationCapabilities,
  wrap(argv, { worktree, outputDir, scratch = [], cwd, env, envNames, spawn = spawnSync, capabilities }) {
    const grants = verificationWriteGrants({ worktree, outputDir, scratch });
    if (grants.some(grant => /[\s:%\\\x00-\x1f\"']/.test(grant))) throw new Error('systemd verifier grants cannot contain systemd path-list metacharacters');
    const managerEnvNames = resolveManagerEnvNames({ spawn });
    const properties = buildVerificationExtraProperties({ worktreeRootReal: worktree,
      outputDirReal: outputDir, readWritePaths: scratch, capabilities });
    const args = buildWorkerIsolationArgs({
      unit: `aiwg-verify-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      memoryMax: '2G', command: argv[0], args: argv.slice(1), cwd, env, envNames,
      managerEnvNames, kind: 'unit', extraProperties: properties, pipe: true, wait: true,
    });
    return [resolveSystemdRun(), ...args.slice(1)];
  },
};
