// Ordered operator phases produce an accepted record only from complete public evidence in the qualification account.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname, release } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { refuse } from './qualification-input.mjs';
import { impl } from './qualification-api.mjs';
import { hash, protectedDirectory, saveEvidence, sourceDigest } from './qualification-evidence.mjs';
import { operatorContext } from './qualification-operator.mjs';
import { bootstrap } from './qualification-bootstrap.mjs';
import { qualificationAccount } from './qualification-account.mjs';
import { bootstrapWorkspace } from './qualification-workspace.mjs';
import { recordQualification } from './qualification-record.mjs';
import { preflight } from './phase-preflight.mjs';
import { offlineRoot } from './phase-offline-root.mjs';
import { strictEnrollment } from './phase-strict-enrollment.mjs';
import { nativeApproval } from './phase-native-approval.mjs';
import { offlineBundle } from './phase-offline-bundle.mjs';
import { boundaryVectors } from './phase-boundary-vectors.mjs';
import { routineSeparation } from './phase-routine-separation.mjs';
import { cancel } from './phase-cancel.mjs';
import { remove } from './phase-remove.mjs';
import { deadline } from './phase-deadline.mjs';
import { wireFaults } from './phase-wire-faults.mjs';
import { wrongPinOnce } from './phase-wrong-pin-once.mjs';
import { successor } from './phase-successor.mjs';
import { historicalVerification } from './phase-historical-verification.mjs';
import { lostQuorum } from './phase-lost-quorum.mjs';
export const PHASES = Object.freeze(['preflight', 'offline-root', 'strict-enrollment', 'native-approval', 'offline-bundle', 'boundary-vectors',
  'routine-separation', 'cancel', 'remove', 'deadline', 'wire-faults', 'wrong-pin-once', 'successor', 'historical-verification', 'lost-quorum']);
const drivers = [preflight, offlineRoot, strictEnrollment, nativeApproval, offlineBundle, boundaryVectors, routineSeparation,
  cancel, remove, deadline, wireFaults, wrongPinOnce, successor, historicalVerification, lostQuorum];
const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
const run = (path, argv) => {
  const result = spawnSync(path, argv, { env: { LC_ALL: 'C' }, cwd: '/', encoding: 'utf8', input: '', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192 });
  return { status: result.error || result.signal ? 2 : result.status, stdout: result.stdout ?? '' };
};
export async function qualifyPiv(options, dependencies = {}) {
  const account = await (dependencies.account ?? qualificationAccount)(options);
  const { withQualificationEnvironment } = await impl('effects/qualification-environment.js');
  return withQualificationEnvironment(account.homedir, () => runQualification(options, dependencies, account));
}
async function runQualification(options, dependencies, account) {
  process.umask(0o077);
  await (dependencies.terminal ?? (async () => {
    const { realpathSync } = await import('node:fs');
    const { openHardwareTerminal } = await impl('effects/hardware-terminal.js');
    try { const terminal = openHardwareTerminal({ path: realpathSync('/usr/bin/python3') }, [fileURLToPath(new URL('piv-signer.py', import.meta.url))]); terminal.close(); }
    catch { refuse('PIV_FOREGROUND_TERMINAL_REQUIRED'); }
  }))();
  const startedAt = new Date().toISOString();
  const report = { schemaVersion: 'aiwg.piv-qualification-report.v1', startedAt, endedAt: startedAt, operator: options.operator, host: hostname().split('.')[0],
    environment: { runtime: process.version, kernel: release(), os: 'linux', packageDigest: hash(readFileSync(join(packageRoot, 'package.json'))), sourceDigest: sourceDigest(), tools: [] },
    device: null, digests: { root: null, body: null, spki: null, approval: null, bundle: null }, phases: [],
    counts: { nativeCaptures: 0, pinPrompts: 0, touches: 0, routinePrompts: 0 }, protectedFiles: [], maxAuditPairMs: null, vectors: [],
    unmetCriteria: [], unqualifiedVendorBehaviours: [], operatorAccepted: false, independentCheck: false };
  const ctx = { options, dependencies, account, report, execute: dependencies.run ?? run, ...await operatorContext(dependencies) };
  const { hardwareCaseSatisfied } = await impl('effects/host-registry/hardware-qualification-policy.js');
  const phase = async index => {
    const begin = performance.now(); let result;
    try { result = await drivers[index](ctx); }
    catch (error) {
      // Name an operator decline; every other unexpected error stays opaque so no detail leaks into evidence.
      const reason = error?.message?.startsWith('ADMINISTRATIVE_GRANT_REQUIRED') ? 'PIV_ADMINISTRATIVE_GRANT_REQUIRED'
        : /^[A-Z][A-Z0-9_]{1,100}$/.test(error?.pivReason ?? '') ? error.pivReason
        : error?.message === 'OPERATOR_CONSENT_DECLINED' ? 'OPERATOR_CONSENT_DECLINED' : 'PIV_PHASE_UNAVAILABLE';
      result = { status: 'blocked', reason };
    }
    const durationMs = Math.ceil(performance.now() - begin);
    report.phases.push({ id: PHASES[index], status: result.status, argv: result.argv ?? ['in-process', PHASES[index]],
      exitCode: result.exitCode ?? null, reason: result.reason, durationMs, newGrants: result.newGrants ?? null, committedGrantIds: result.committedGrantIds ?? [] });
    dependencies.phaseFinished?.(report.phases.at(-1));
    return result.status === 'passed';
  };
  let record;
  await phase(0);
  if (report.phases[0].status === 'passed') {
    try {
      await (dependencies.workspace ?? bootstrapWorkspace)(ctx);
      await bootstrap(ctx, async () => {
      let ready = true;
      for (let index = 1; index < PHASES.length; index++) {
        if (ready || index >= 12 || index === 11 && !options['test-wrong-pin-once']) { await phase(index); ready &&= hardwareCaseSatisfied(report.phases.at(-1)); }
        else report.phases.push({ id: PHASES[index], status: 'not-run', argv: [], exitCode: null, reason: 'REQUIRED_PREDECESSOR_FAILED', durationMs: 0, newGrants: null, committedGrantIds: [] });
      }
      report.unmetCriteria = report.phases.filter(p => !hardwareCaseSatisfied(p)).map(p => p.id);
      if (!report.unmetCriteria.length) record = await recordQualification(ctx);
    }); } catch (error) {
      const reason = error?.message?.startsWith('ADMINISTRATIVE_GRANT_REQUIRED') ? 'PIV_ADMINISTRATIVE_GRANT_REQUIRED'
        : /^[A-Z][A-Z0-9_]{1,100}$/.test(error?.pivReason ?? '') ? error.pivReason
        : error?.message === 'OPERATOR_CONSENT_DECLINED' ? 'OPERATOR_CONSENT_DECLINED' : 'PIV_BOOTSTRAP_OR_ACCEPTANCE_FAILED';
      report.unmetCriteria.push(reason);
      if (/RECOVERY_REQUIRED|REPIN_REQUIRED|GRANT_REQUIRED|INVALIDATION_SET_GREW/.test(reason)) {
        const { recoveryMessage } = await import('./qualification-recovery.mjs');
        process.stderr.write(reason + ': ' + recoveryMessage(reason) + '\n');
      }
    }
  }
  while (report.phases.length < PHASES.length) report.phases.push({ id: PHASES[report.phases.length], status: 'not-run', argv: [], exitCode: null,
    reason: 'PREFLIGHT_OR_BOOTSTRAP_BLOCKED', durationMs: 0, newGrants: null, committedGrantIds: [] });
  report.unmetCriteria = [...new Set([...report.unmetCriteria, ...report.phases.filter(p => !hardwareCaseSatisfied(p)).map(p => p.id)])];
  if (!record) { report.operatorAccepted = false; report.endedAt = new Date().toISOString(); }
  if (!record && !dependencies.account) protectedDirectory(options['evidence-dir'], account.uid);
  const evidence = record && ctx.exportedEvidence ? ctx.exportedEvidence : saveEvidence(options['evidence-dir'], report);
  return { status: record ? 'passed' : 'blocked', exitCode: record ? 0 : 2, ...evidence, report, record };
}
