// Human syntax for registry lifecycle operations; unsupported stubs are deliberately absent.
export function registryKeysUsage(): string {
  return `Signing setup:
  aiwg effect keys status --workspace ABS [--format text|json] [--json]
  aiwg effect keys inspect --workspace ABS [--format text|json] [--json]
    Read public setup metadata and the next command; no private keys are read.
  aiwg effect keys adopt --workspace ABS --tenant ID --project ID
    --expected-config-digest sha256:HEX --expected-registry-digest sha256:HEX|absent --trust none|existing|archive-invalid
    --subsystem S (--dormant | --id ID --kind file --path ABS --confirm-loaded-key)
    --interactive [--dry-run]
    Approve existing signing locations on this computer; repeat a group for each subsystem.
    For keychain groups: --kind keychain --service NAME --account NAME.
    Public identity review: --expected-keyid sha256:HEX | --public-key-file ABS.
    Existing trust: --trust-root ABS --trust-state ABS --expected-root-sha256 HEX --expected-root-version N.
    Replacement: --next-root ABS --expected-next-root-sha256 HEX.
    Invalid trust: --expected-root-file-digest sha256:HEX|absent --expected-state-file-digest sha256:HEX|absent --archive-reason TEXT.
    State repair: --repair-state --expected-state-file-digest sha256:HEX|absent.
    Administrative review: --prepare-admin-plan ABS.
    For detached file adoption use --plan [--approver-key-id HEX] instead of --interactive.
    Supply known public identities and --trust none or pinned existing. Review and sign offline.
  aiwg effect keys adopt --apply-plan PLAN --approval SIGNATURE [--retry]
  aiwg effect keys init --workspace ABS --subsystem S [--expected-keyid sha256:HEX]
    [--expected-registry-digest sha256:HEX] --interactive [--dry-run]
    Initialize an absent ledger using an adopted signing source.
  aiwg effect keys enroll --workspace ABS --subsystem S --routine-ref ID
    --expected-registry-digest sha256:HEX [--interactive | --authorize DIGEST | --grant ID] [--dry-run]
    Bind an existing public routine provider without changing approval policy.
  aiwg effect keys register --workspace ABS --record-kind tool|credential-input|provider|qualification
    --record-file ABS --expected-registry-digest sha256:HEX [--dry-run]
    Apply the reviewed proposal with --interactive | --authorize DIGEST | --grant ID.
    Public descriptors only; exported sources require product qualification.
    Hardware registration describes SPKI without signing or PIN and remains approval-only.
  aiwg effect keys enroll --workspace ABS --principal ID --tier T --approval-ref ID
    --delegation ID [--delegation ID ...] --enable-strict --all-writers-upgraded
    --expected-registry-digest sha256:HEX [--next-root FILE --expected-next-root-sha256 HEX --expected-installed-root-sha256 HEX]
    [--interactive | --grant ID | --authorize sha256:PLAN] [--dry-run] [--json]
    Requires a distinct registered file or qualified PIV hardware approval key and verified writers.
    --provision is unsupported; the approval source must already be registered.
    Prints exact reapprovalRequired rows. One way: legacy positive authority cannot be restored.
  aiwg effect keys rebind --workspace ABS --project-id ID --expected-record-digest sha256:HEX
    --expected-registry-digest sha256:HEX --subsystem S --routine-ref ID [--key-path ABS] [--dry-run]
    Review a changed workspace or provider selector; --repin-tool reviews a changed pinned helper.
  aiwg effect keys retire|unenroll --workspace ABS --reason TEXT --expected-registry-digest sha256:HEX [--dry-run]
    Retain authority history while retiring a project or binding; --authorization-project-id ID selects surviving authority.
  aiwg effect keys policy recapture --workspace ABS [--dry-run]
    Review changed captured policy. Apply with --interactive | --authorize DIGEST | --grant ID.
  aiwg effect keys enroll --workspace ABS --retry --transaction-id ID --interactive [--restore-previous]
    Resume a pending transaction.
  Output: --format text|json, --json. Help: --help, -h. S: review|job|delivery|custom.
  Trust replacement uses aiwg verify trust repin --help.`;
}
