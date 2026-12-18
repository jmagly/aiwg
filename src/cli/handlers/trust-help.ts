// Public lifecycle syntax shared by verify and all trust subcommand help routes.
export function trustLifecycleUsage(): string {
  return `Trust lifecycle (inspect and compare the fingerprint before installing):
  aiwg verify trust bootstrap --workspace ABS --root ABS --fingerprint HEX
    --expected-registry-digest sha256:HEX --first-enrollment --ack-first-enrollment-no-admin --interactive [--dry-run]
    Install a first signed root and state after terminal consent.
  aiwg verify trust bootstrap --root FILE --fingerprint HEX --state FILE
    Create public state only, outside live authorization paths.
  aiwg verify trust update --workspace ABS --next ABS --fingerprint HEX
    --expected-installed-root-sha256 HEX --expected-registry-digest sha256:HEX [--interactive | --authorize DIGEST | --grant ID] [--dry-run]
    Accept a signed forward transition with the existing authority.
  aiwg verify trust update --workspace ABS --accept-forward --next ABS --expected-installed-root-sha256 HEX [--expected-registry-digest sha256:HEX] [--dry-run]
    Accept an already staged forward pair after adoption.
  aiwg verify trust update --workspace ABS --repair-state --expected-root-sha256 HEX --expected-state-file-digest sha256:HEX|absent [--dry-run]
    Repair state from retained accepted history.
  aiwg verify trust repin --workspace ABS --previous-root ABS --root ABS --fingerprint HEX
    --pin-source same-computer|checked-elsewhere [--ack-same-computer] [--ack-dropped-revocations sha256:PLAN]
    [--expected-registry-digest sha256:HEX] --interactive [--dry-run]
    Review replacement authority and revocations after expiry.
  aiwg verify trust status [--workspace ABS | --state FILE] [--json]
    Read public trust state and host acceptance when available.
  aiwg verify trust bootstrap|update|repin --workspace ABS --authorize DIGEST
    Apply a frozen administrative preview using signed grants.
  aiwg verify trust bootstrap|update|repin --workspace ABS --retry --transaction-id ID --interactive
    Resume a pending transaction. Common output: --json; help: --help, -h.`;
}
