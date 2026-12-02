---
name: sys-host-audit
description: Read-only host audit of server resources, hardware, OS, disk usage, running services and listening ports; collect a baseline or compare with host documentation using Sys Host Profiler.
trigger: when the operator requests a host audit, doc verification, or drift check for a specific host
triggers:
  - "audit host"
  - "host audit"
  - "disk usage on"
  - "audit this host"
  - "host disk usage"
  - "what's running on this server"
  - "profile this machine before we put agents on it"
  - "check the box's resources and services"
  - "inspect server hardware and listening ports"
  - "summarize this computer's memory storage and daemons"
---

# Host Audit

## Purpose

Audit the current host or a specified remote host using the existing **Sys Host Profiler** agent. Collect a read-only resource and service snapshot, even when no documentation exists. When a sanitized system-spec or `host-profile.yaml` is available, compare it with live state and report documentation drift. Requests to profile a machine before putting agents on it produce this snapshot only; runner planning and provisioning are separate work.

## Collection Safety

- NEVER read or print credentials, keys, tokens, environment values, or private config. This includes `.env`, SSH/provider credential files, process environments, service environment directives, and private CLI config contents.
- NEVER use sudo or require elevated privileges. Skip unavailable or restricted probes and report `UNABLE_TO_VERIFY`; do not change services, packages, permissions, or host configuration.
- Use bounded metadata commands only. Do not dump config files, service definitions, process command lines, logs, or home directories. If identifying installed agent CLIs, collect executable/config-directory names only, never config contents.
- Redact anything sensitive before it reaches terminal output, saved artifacts, or the report. Omit uncertain fields and note the collection gap rather than capture raw output for later cleanup. Do not copy sensitive values from documentation into comparisons or suggested diffs.
- For remote collection, use `ssh -o ConnectTimeout=10`; report connection failures after at most two retries.

## Workflow

### 1. Load Documentation

Use an approved, sanitized system-spec, `host-profile.yaml`, `config/live-host-inventory.yaml`, or CMDB export when available. Parse only documented inventory fields for the named host. Record baseline provenance and age; do not query a remote CMDB without authorization. If no safe baseline exists, continue collection and mark the report `BASELINE` (no diff available); never search private configuration for a baseline.

### 2. Collect Live State

Collect locally for "this host", or connect to the specified host. Record the collection timestamp in UTC. Run only permitted probes and filter/redact potentially sensitive metadata before output:

```bash
# Identity
hostname -f

# CPU
lscpu

# Memory
free -h

# Storage
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,MODEL
df -h

# Network
ip -br addr
ip -br link
ss -tln

# OS
cat /etc/os-release
uname -r

# Services
systemctl list-units --type=service --state=running --no-pager --no-legend --plain | awk '{print $1, $3, $4}'

# Encryption
lsblk -o NAME,FSTYPE | grep -i crypt
cryptsetup status /dev/mapper/* 2>/dev/null

# RAID
cat /proc/mdstat 2>/dev/null
```

Extend this snapshot with the following bounded probes. All commands retain the
no-elevation rule above. Missing tools, permission errors, timeouts and partial
results are `UNABLE_TO_VERIFY`, never a healthy or absent result. Do not install
tools, run SMART self-tests, vacuum journals, remove snaps or enable linger.

| Area | Read-only collection and limits |
|------|--------------------------------|
| Disk breakdown | `timeout 20 du -x -s -B1 /var/log /var/lib /var/cache /srv 2>/dev/null` gives fixed-category totals on each filesystem. Use only operator-approved paths, never enumerate private home/worktree filenames; note permission gaps and mounts excluded by `-x`. |
| Storage health | `timeout 10 smartctl -H /dev/DEVICE` for a device identified by `lsblk`; no `-t`, `-s`, or other device-changing options. Restricted devices remain unknown. |
| Journal capacity | `journalctl --disk-usage` only; never collect journal entries. |
| Snap revisions | `snap list --all` projected to package name, version, revision and disabled status only; do not remove old revisions. |
| Timers and user units | `systemctl list-timers --all --no-pager` projected to unit names and next/last times, with descriptions omitted. Repeat the service and timer metadata probes using `systemctl --user`; an unavailable user bus is unknown. |
| Linger | `loginctl show-user USER -p Linger --value` for the authorized account only; never `enable-linger`. |
| SSH posture | `sshd -T` (or operator-approved `-C` Match context), filtered in-process to `passwordauthentication`, `permitrootlogin`, `pubkeyauthentication`, `maxauthtries`, `allowtcpforwarding` and `x11forwarding`. Never dump raw config or key paths. If unprivileged effective-config inspection fails, request sanitized operator results. |
| Firewall | Use the installed backend's read-only status view, e.g. `ufw status`, `firewall-cmd --state`, or `nft list ruleset`. Project only default policies and approved listener rules through the governance boundary before output; omit comments and private addresses. Permission failures remain unknown; no sudo. |
| Sudo posture | Record safe owner-provided booleans for administrative membership, passwordless grants and sudoers review date. Never read sudoers, run sudo, or infer effective policy from group membership alone. |
| Agent CLIs | Use `command -v` for `codex`, `claude`, `muse`, `grok`, `pi`, `hermes`, `opencode`; report executable names and presence only. Check existence of their documented config directories for the authorized account using directory tests; report basenames only. Never list directory entries, read contents, run auth/status commands, or invoke a CLI that may initialize state. |

For all probes, enforce a per-command timeout and bounded output; retain only
allowlisted fields after `ops-information-governance` sanitization, before any
terminal or artifact emission. Reuse `host-hardening` for deeper assessment of
sanitized SSH/firewall controls; audit never invokes its operator-only dead-man
helpers. No probe failure authorizes a host change.

### 3. Compare

For each sanitized documented field, compare against the live value. With no baseline, report the snapshot without pass/fail drift totals.

| Category | Field | Documented | Actual | Status |
|----------|-------|-----------|--------|--------|
| Hardware | CPU Model | {doc_value} | {live_value} | MATCH / DRIFT / MISSING |
| Hardware | RAM Total | {doc_value} | {live_value} | MATCH / DRIFT / MISSING |
| Network | {iface} IP | {doc_value} | {live_value} | MATCH / DRIFT / MISSING |
| ... | ... | ... | ... | ... |

### 4. Classify Findings

- **MATCH**: Documented value matches live state
- **DRIFT**: Documented value differs from live state
- **MISSING_DOC**: Live system has something not documented
- **MISSING_LIVE**: Documentation claims something that doesn't exist on the host
- **UNABLE_TO_VERIFY**: Could not collect live data for comparison (e.g., requires root)

### 5. Produce Audit Report

```markdown
# Host Audit: {hostname}
**Date**: {timestamp}
**Baseline**: {sanitized document path or BASELINE — no prior profile}
**Overall**: {pass_count}/{total_count} checks passed ({percentage}%)

## Drift Detected
| Field | Documented | Actual | Severity |
|-------|-----------|--------|----------|

## Undocumented Items
| Category | Item | Details |

## Recommended Actions
1. Update system-spec: {specific_fields}
2. Investigate: {unexpected_findings}
```

## Output

- Resolve `aiwg artifacts path --json --check-write` before writing. Save the
  sanitized report beneath returned `artifact_root` at `ops/audit/host/` with a
  safe host identifier and UTC timestamp. If the configured store is unavailable,
  stop; never fall back to a repository-local payload directory.
- Audit report with pass/fail per field
- Suggested diff to update the system-spec document
- Severity classification (cosmetic / operational / security-relevant drift)
- Collection gaps and redacted fields, with no sensitive values in any output
- Inventory/CMDB reconciliation is a proposed field-level diff only; never update
  inventory or CMDB during audit. For a persistent runner conversion, hand this
  report to the `agent-runner-host-plan` flow; auditing does not provision it.
