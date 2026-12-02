# Lockout-safe host-hardening plans

The security-engineering `host-hardening` skill reviews sanitized baselines and
produces a plan. AIWG never runs root changes, even when asked to apply a plan.
Its offline `check.mjs` and published-port static check remain read-only.
For SSH restrictions, firewall rules and other lockout-sensitive changes,
`plan.transaction` names an operator-run transaction, rollback window, actual
expiry recording, pre-change backup/undo steps and confirmation checks.

The optional helper is adapted from the **BT6 workspace** `lib-deadman.sh`,
bt6-ops #44, whose unconfirmed change rolled back on a production host.
It ships inside the existing skill and its generated security-engineering
plugin copy; it adds no skill, daemon or AIWG execution subsystem.

## Operator sequence

Use Bash as root on a systemd Linux host. Dependencies are GNU coreutils,
`flock`, `systemd-run` and `systemctl`. Non-systemd hosts are unsupported.
First review the exact diff, named service checks, console break-glass access,
a second key-based login and the recovery session. Choose a window long enough
for those checks. Record the actual expiry when arming; the baseline capture
timestamp is not the timer start time.

The following is an operator example for a separately authorized SSH change.
Review the path, reload command and timeout for the host. Any failed begin,
backup or undo registration means **stop before changing anything**.

```bash
# In the operator's root Bash recovery session:
source "$AIWG_ROOT/agentic/code/frameworks/security-engineering/skills/host-hardening/scripts/lib-deadman.sh"
txn_begin ssh-access 300 || exit 1
txn_backup /etc/ssh/sshd_config || exit 1
# Include every affected Include/drop-in file too, including new absent paths.
# Undo runs AFTER file restoration. Register dependent steps in reverse order.
txn_add_undo 'sshd -t && systemctl reload sshd' || exit 1
printf 'Rollback epoch deadline: '; cat "$TXN_DIR/deadline"
# Operator now makes ONLY the reviewed change, runs sshd -t, and reloads sshd.
```

Change → verify from a second session → confirm. Keep the recovery session
open. From a new session, verify the intended account's key-based login,
effective SSH Match policy, IPv4/IPv6 exposure and every named service health
check. Only after those succeed, confirm from the operator's root session:

```bash
txn_confirm ssh-access || exit 1
txn_status ssh-access  # confirmed
```

A fresh root shell can source the library and confirm/status by name.
`txn_status NAME` also selects the transaction for subsequent backup/undo calls.
Do not confirm if verification fails or takes too long: let the timer restore
files and run undo commands. File restoration alone does not restore runtime
firewall state or reload a daemon; register reviewed native restore/reload
commands for those effects. Undo commands must be self-contained, use absolute
paths, and must not depend on interactive shell variables or functions.

## Semantics and limits

- `txn_begin NAME SECONDS` accepts 1–64 letters, digits, underscores or hyphens
  and a positive integer number of seconds (up to eight digits). It refuses an
  existing pending/rolling-back transaction with that name. Never mutate until
  begin has successfully verified the armed timer.
- The default `TXN_ROOT` is `/root/aiwg-hardening/txn`. Storage and transaction
  directories are private, owned by the invoking UID with mode 0700; production
  operators run as root. Existing insecure storage is rejected. Keep its
  ancestors trusted, stable and inaccessible to other writers.
- Backups accept normalized absolute paths other than `/`, reject symlinked
  parents and transaction storage/ancestors, preserve files/directories/leaf
  symlinks with `cp -a`, and remember absent paths for removal. Duplicate backup
  keeps the first original; overlapping trees are rejected. Keep parent paths
  stable and writable during rollback. This is a copy backup, not a filesystem
  snapshot; concurrent writers and special/mounted files need separate review.
- Rollback restores paths, then executes trusted operator undo commands in
  reverse registration order. All steps are attempted; any failure records
  `failed`. Review failure output before retrying the saved `rollback.sh` as
  root; undo commands must tolerate retries. Successful rollback is idempotent.
- State writes and the current-transaction pointer are atomic renames. A shared
  lock serializes backup, undo registration, confirmation and rollback.
  Confirmation requires `pending`, time before the stored deadline, a loaded
  active timer and an inactive rollback service. It stops the timer and checks
  for a queued service before committing `confirmed`. A stop race/failure
  triggers immediate rollback and refuses confirmation.
- `txn_status NAME` reports `pending`, `rolling-back`, `confirmed`, `rolled-back`
  or `failed`; missing/invalid names fail. Failed arming records `failed` and
  never authorizes a change. Transaction directories are retained for recovery;
  operators archive/remove them after verifying no timer/service remains.
- Transient timers require a running systemd manager; they do not survive
  reboot or protect against a powered-off host. Keep console recovery available.

For unprivileged offline tests, override `TXN_ROOT` with a private temporary
root, `SYSTEMD_RUN` with a fake timer executable and `SYSTEMCTL` with a fake
liveness/stop executable. Test the saved callback rather than calling real
systemd or sudo. Production defaults use the native commands.
