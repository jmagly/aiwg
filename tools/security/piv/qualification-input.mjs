// Closed operator grammar and Linux user setup; no credential inputs.
import { isAbsolute, normalize } from 'node:path';
export const refuse = reason => { throw Object.assign(new Error(reason), { pivReason: reason }); };
export const PIV_HELP = `Usage: node tools/security/qualify-piv-signer.mjs --workspace ABS --device-serial PUBLIC_ID --root-slot SLOT --approval-slot SLOT --evidence-dir ABS --operator LABEL --interactive [--test-wrong-pin-once]

Qualify your own YubiKey on Linux in your foreground controlling terminal.
--help never touches a device. Allow about 20 minutes; accept within one hour
of the run starting (the review prompt shows "Accept by HH:MM").
1. Use your normal non-root Linux account, uid == euid and its real HOME.
   Start a clean shell with no PIN/PUK/MANAGEMENT KEY/TOKEN/SECRET/LD_/PYTHON/
   NODE_OPTIONS/AIWG_CONFIG/XDG_ (including XDG_RUNTIME_DIR), artifact overrides
   or any GIT_* variables. No HOME or XDG relocation is allowed.
   A dedicated account is optional extra isolation, not a requirement.
   umask 077
   mkdir -m 700 "$HOME/piv-qualification-workspace" "$HOME/piv-qualification-evidence"
   Use absolute canonical paths under your account home. The workspace must be
   empty and never enrolled, or resume a workspace recorded by an earlier run
   using its original evidence directory. Never delete authority to retry.
   Other projects are allowed. Before any account write, review qualifications
   that planned writes would invalidate and type exactly invalidate to consent.
2. Preprovision test slots yourself using reviewed vendor tooling:
   slot 9a: P-256 offline root, PIN Always, touch Always;
   slot 9c: Ed25519 online approval, PIN Always, touch Always.
   YubiKey 5 series PIV, firmware tested 5.7.1; capability is measured.
   Never reset, generate, import, overwrite keys or change retries during the run.
   Arrange PCSC access and reviewed root-owned Python/ykman/ykcs11 tooling first.
   On Ubuntu the package is ykcs11, not libykcs11. The helper requires raw
   CKM_EDDSA with NULL parameters; OpenSC, FIDO/SSHSIG and prehash are unsupported.
   Python helpers use -I -B -S; ykman uses -I -B for distribution packages.
   Review root-owned transitive Python and libykcs11 dependencies; they are not
   exhaustively hash-pinned. No package installation is performed by this tool.
3. Prepare public python-tool.json and module-tool.json in the evidence directory
   using HostKeyRegistry.v1.schema.json tool records: canonical paths, actual
   owner/mode/version/digests and reviewed dependency closure. Exactly one
   compatible Python/helper/ykman and vendor libykcs11 pair is required.
   Read-only preflight validates descriptors in memory first. The run records
   ownership, creates a fresh software routine source, adopts this workspace and
   initializes its custom ledger through normal reviewed terminal transactions.
   It registers your supplied public tool records through those same gates.
   Existing compatible tool registrations may be reused without descriptor files.
   The public registration command is:
   aiwg effect keys register --workspace ABS --record-kind tool --record-file ABS
     --expected-registry-digest sha256:HEX --interactive
4. Run the command above. Review every displayed plan and type its exact digest.
   In a SECOND terminal inspect and externally sign the displayed root-body.bin
   with the offline P-256 slot: SHA-256 exactly once, DER signature. Save only
   root-signature.der (0600) at the displayed path; return and type signature-ready.
   The script attaches/inspects/installs the root, enrolls strict floors and opens
   a genuine native role form. Confirm, enter one PIN at the trusted prompt and
   touch once. Report observed counts. Follow the boundary and failure prompts:
   cancel = empty Enter at PIN; remove = unplug after PIN before touch;
   deadline = withhold touch. Reconnect only when instructed.
   PIN is entered only on helper fd 3 with echo disabled. Never put PIN, PUK or
   management-key values in flags, environment, files, chat or transcripts.
   Review the report and accept the digest-linked qualification before its deadline.

Hardware signing is available on Linux after your own qualification. Selection,
strict enrollment and tool resolution still refuse missing/changed evidence or
mismatched devices, tools, Node or kernel. Acceptance is not hardware attestation
or an independent check. A root-only pass cannot qualify online approvals.
Optional wrong-PIN, successor, historical verification and lost-quorum exercises
remain deferred (#5113). --test-wrong-pin-once requires sufficient retries and
separate explicit consent; never test lockout. Required unrun cases exit nonzero.
See docs/guides/piv-qualification-operator.md for the walkthrough and real-project enrollment.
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
