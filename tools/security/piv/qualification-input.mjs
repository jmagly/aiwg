// Closed operator grammar and disposable-account instructions; no credential inputs.
import { isAbsolute, normalize } from 'node:path';
export const refuse = reason => { throw Object.assign(new Error(reason), { pivReason: reason }); };
export const PIV_HELP = `Usage: node tools/security/qualify-piv-signer.mjs --workspace ABS --device-serial PUBLIC_ID --root-slot SLOT --approval-slot SLOT --evidence-dir ABS --operator LABEL --interactive [--test-wrong-pin-once]

Run by hand on titan, in a foreground controlling terminal. No device is touched by --help.
1. An administrator creates a disposable local account with files-only NSS:
   sudo useradd --create-home --home-dir /var/lib/aiwg-piv-fixture --shell /bin/bash aiwg-piv-fixture
   sudo chmod 0700 /var/lib/aiwg-piv-fixture
   Grant only this fixture account access to the selected disposable token through
   the host PCSC policy. Do not grant production home, key stores or agent sockets.
2. In the operator's normal vendor tooling, pre-provision DISPOSABLE test keys:
   slot 9a: P-256 offline root, PIN Always, touch Always;
   slot 9c: Ed25519 online approval, PIN Always, touch Always.
   Use a dedicated test YubiKey; keep production slots disconnected. These are
   manual prerequisites, not commands this script runs. Never reset, generate,
   import, overwrite or change retry counts during qualification. Have an
   independently provisioned successor Ed25519 identity for the rotation case.
3. Log in: sudo -iu aiwg-piv-fixture
   umask 077
   mkdir -p /var/lib/aiwg-piv-fixture/workspace /var/lib/aiwg-piv-fixture/evidence
   On Ubuntu check apt-cache policy ykcs11 (the package is ykcs11, not libykcs11).
   Have the administrator install/review the RC and vendor closure in root-owned,
   nonwritable paths before the run; libykcs11 is not installed on titan.
   Resolve the vendor CKU_USER/context-specific login prerequisite first; local
   source/docs were unavailable to the worker. One PIN entry, no login retry.
   Helpers use python3 -I -B -S; ykman uses -I -B for dist-packages. Its package
   closure and libykcs11 transitive libraries rely on root ownership, not hashes.
   Register the pinned Python interpreter, all helper .py files, ykman and its
   dependency closure, and libykcs11 closure in the existing host registry.
   Use: aiwg effect keys register --workspace ABS --record-kind tool --record-file ABS
     --expected-registry-digest sha256:HEX --interactive (one public tool at a time).
   For the public hardware record use --record-kind provider. It requires a full
   operator-accepted hardware qualification/report in the protected evidence store;
   incomplete evidence refuses. Then keys enroll --principal ID --tier standard
     --approval-ref ID --delegation ID --enable-strict --all-writers-upgraded
     --workspace ABS --expected-registry-digest sha256:HEX --interactive.
   Start with a fresh adopted software routine source and initialized custom ledger.
   The script constructs a fixture-only candidate, authors/exports an offline P-256
   root, pauses for an external DER signature, attaches/inspects/installs, enrolls
   strict floors and asks a genuine native role form. Enter one PIN and touch.
   It then verifies the public bundle and drives boundary/routine/failure cases.
   Review the complete report before accepting the digest-linked qualification.
   No synthetic or provisional qualification is published. No HOME/XDG override.
   HARDWARE_SIGNING_QUALIFIED stays false: only this in-process candidate scope
   can use hardware. A separate PR reviews real titan evidence before release.
4. Run the command above with those absolute directories and actual public serial.
   Firmware 5.7.1 is eligible: capability is measured, never threshold-refused.
   The helper prefers vendor libykcs11 for pure CKM_EDDSA with NULL parameters;
   OpenSC, FIDO/SSHSIG, prehash and P-256 approval substitution are unsupported.
   PIN is entered only on helper fd 3 with echo disabled. Never put PIN, PUK or
   management-key values in flags, environment, files or terminal transcripts.
   Optional --test-wrong-pin-once requires reviewing sufficient remaining retries
   and a separate explicit choice; never attempt real PIN lockout.

Offline root and online approval outcomes remain separate. Required unrun cases
return nonzero; optional wrong-PIN, successor/history and lost-quorum exercises
remain explicit not-run outcomes with reasons. A root-only pass cannot qualify online approvals. Evidence has
public hashes/statuses only. Operator acceptance is not hardware attestation.
No independent check.
`;
export function parsePivArguments(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  const values = ['workspace', 'device-serial', 'root-slot', 'approval-slot', 'evidence-dir', 'operator'];
  const booleans = ['interactive', 'test-wrong-pin-once'], result = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2);
    if (!argv[i].startsWith('--') || ![...values, ...booleans].includes(name) || Object.hasOwn(result, name)) refuse('PIV_ARGUMENTS_INVALID');
    if (booleans.includes(name)) result[name] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith('--') || /[\x00-\x1f\x7f]/.test(value)) refuse('PIV_ARGUMENTS_INVALID');
      result[name] = value;
    }
  }
  if (values.some(name => !result[name]) || !result.interactive) refuse('PIV_INTERACTIVE_ARGUMENTS_REQUIRED');
  for (const name of ['workspace', 'evidence-dir']) if (!isAbsolute(result[name]) || normalize(result[name]) !== result[name]) refuse('PIV_ABSOLUTE_PATH_REQUIRED');
  if (!/^[0-9]{1,16}$/.test(result['device-serial']) || !/^[\p{L}\p{N} ._-]{1,80}$/u.test(result.operator)) refuse('PIV_ARGUMENTS_INVALID');
  const slot = /^(9a|9c|9d|9e|8[2-9a-f]|9[0-5])$/;
  if (!slot.test(result['root-slot']) || !slot.test(result['approval-slot']) || result['root-slot'] === result['approval-slot']) refuse('PIV_DISTINCT_SLOTS_REQUIRED');
  return result;
}
