# Persistent Agent Runner Host Plan: {safe-host-id}

## Purpose

Plan conversion of the audited host into a persistent multi-provider runner.
Status: DRAFT, never applied. No installation, authentication or service changes
are authorized by this document. Classification: {classification}; owner: {owner};
allowed artifact sink: {sink}; retention: {policy}.

## System Topology

- Host and audit reference: {host}, {sanitized-report-path}, {capture-time-UTC}
- OS/architecture and capacity: {OS}, {amd64/arm64}, {CPU/RAM/free-disk}
- Known workloads and reservations: {existing-services-and-required-headroom}
- Collection gaps and stale evidence: {UNKNOWN-controls-and-blocked-decisions}
- Inventory/CMDB baseline and owner: {approved-source-and-age}

## Procedure

These are design decisions and proposed steps for later authorization.

1. **Service account:** {dedicated-unprivileged-account}, restricted groups,
   per-account HOME/config, repository allowlist, no blanket sudo or Docker socket.
   Record owner, maintenance access and console break-glass responsibilities.
2. **Supervision:** choose system or user systemd unit; explain the choice.
   For user units plan `Linger=yes`; do not enable it now. Specify `Restart=on-failure`,
   `RestartSec`, `StartLimitIntervalSec`, `StartLimitBurst`, `MemoryMax`, `CPUQuota`,
   `TasksMax`, concurrency and disk limits with explicit values justified by audit
   headroom. A system unit must specify `User=`. Include a stop/disable recovery plan.
3. **Providers:** complete every row; deferred/unsupported providers need reasons.

   | CLI | OS/architecture support | Pinned install source/version | Account/HOME | Auth method/reference | Verification proposal |
   |-----|-------------------------|-------------------------------|--------------|-----------------------|-----------------------|
   | codex | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | claude | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | muse | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | grok | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | pi | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | hermes | {review} | {review} | {account} | {reference only} | {redacted smoke check} |
   | opencode | {review} | {review} | {account} | {reference only} | {redacted smoke check} |

   Installation and interactive login happen only in a later authorized operation
   as the intended account. Never copy an operator's credential files. Missing
   architecture support or license/auth evidence remains UNKNOWN; do not fetch it
   while drafting an offline plan.
4. **Router:** map task classes to qualified provider/model roles using existing
   AIWG worker qualification and model resolution. Include capability, observed
   model family, privacy, cost/quota, retry ceiling, fallback and outage behavior.
   Fail closed when no eligible provider exists; never bypass account policy.
5. **Durable layout:** propose persistent paths for worktrees, queues/checkpoints,
   session state, caches and logs, e.g. `/srv/agent-runner` and `/var/lib/agent-runner`.
   Verify their backing filesystems in the audit; never place durable state on
   tmpfs, `/tmp` or `/run`. Define ownership, quotas, backup/restore and retention.
6. **Secrets:** OpenBao references only, with per-service least-privilege policy,
   bootstrap identity, short leases, rotation/revocation and outage behavior.
   Use systemd `LoadCredential=` or a restricted `EnvironmentFile=` as supported.
   Never put secret values in units, arguments, logs, plans or checked-in files.
7. **Observability and limits:** propose redacted journald retention, health and
   progress heartbeat, queue depth, resource/cost alerts and an escalation owner.
   Bound filesystem writes, network egress, repository access, task duration,
   concurrent workers and spend. Define a kill switch and incident isolation.
8. **Reconciliation and handoff:** draft a field-level diff against approved
   `config/live-host-inventory.yaml`/CMDB; do not update them. Reuse IT
   `host-standup` for authorized provisioning and `host-verify` for its supported
   checks; define runner-specific smoke checks separately. Use `host-hardening`
   for read-only recommendations and its existing `lib-deadman.sh`/`rollback.sh`
   transaction for operator-applied lockout-sensitive changes. Name the backup,
   deadline, undo and second-session checks. Any later script goes through
   `ops-runbook-executor` and its `aiwg-requires`/`aiwg-run-as` header preparation,
   payload digest review and existing approval gates. Mark these steps NOT RUN.

## Verification

- Read back the saved plan beneath resolved `artifact_root`; report its real path.
- Confirm all provider rows, unknowns, owners and bounded resource values exist.
- Proposed post-application checks: new account login, fresh host audit,
  systemd restart/reboot survival, durable checkpoint recovery, provider smoke
  checks, quota exhaustion, credential revocation and log redaction. Expected:
  each named check passes; absent evidence stays UNKNOWN. None runs in planning.

## Troubleshooting

- Missing/stale host evidence: request a fresh read-only audit; block affected decisions.
- Unavailable artifact store: stop and report its configuration error; no fallback.
- Unsupported provider or auth method: record the gap and eligible alternatives.

## House Rules for Agents

Reject apply requests. Read sanitized inputs only; never inspect credentials,
install packages, arm rollback timers, create accounts or manage host services.
Sanitize before saving; verify destination authorization and artifact readback.

## What NOT to Fix

Preserve {accepted-host-exceptions}; record owner and rationale. Do not remediate
unrelated audit findings or claim readiness from proposed checks.

## Audit Trail

Drafted: {UTC}; author: {operator}; audit captured: {UTC}; last verified: {UTC}.
Plan path: {resolved-artifact-path}; decision owner: {owner}; host changes: NONE.
