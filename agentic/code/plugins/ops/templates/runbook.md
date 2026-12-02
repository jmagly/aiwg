# {Procedure Name} Runbook

## Purpose
{One paragraph. Include warnings for agents if applicable.}

## Prerequisites
- [ ] {prerequisite 1}
- [ ] {prerequisite 2}

## System Topology
| Component | Value |
|-----------|-------|
| Target host(s) | {hostname} |
| OS | {os version} |
| Service(s) | {service names} |
| Network zone | {zone} |

## Procedure

For script steps, declare the source script path and configured execution user.
Optional markers go in the initial comment/blank header before shell statements:
```bash
#!/usr/bin/env bash
# aiwg-requires: common.sh
# aiwg-requires: service-helpers.sh
# aiwg-run-as: root
```
Remove unused markers. Libraries are prepended in order from the script's own
directory; names must match `^[A-Za-z0-9_.-]+\.sh$` and their realpaths must stay
inside that directory. Missing/non-file libraries, traversal and escaping symlinks
are refused before execution. Only `root` is accepted as a declared run-as value;
without the marker use the configured user. Root uses `sudo -n bash -s`.
Use the executor's runbook script helper before running any script step.
Show resolved library paths/digests, run-as identity, command and payload digest
in the step plan; record them with the step result in governed evidence.
See `$AIWG_ROOT/docs/frameworks/ops-complete/runbook-scripts.md` (BT6 workspace origin).

### Step 1: {Title}
```bash
# {description}
{copy-paste-ready command}
```
**Expected output:**
```
{expected output}
```

### Step 2: {Title}
```bash
# {description}
{copy-paste-ready command}
```
**Expected output:**
```
{expected output}
```

## Verification
```bash
# Verify the procedure completed successfully
{verification command}
```
**Expected output:**
```
{expected output}
```

## Rollback
{Steps to undo this procedure if something goes wrong}

## Troubleshooting
| Symptom | Likely Cause | Resolution |
|---------|-------------|------------|
| {symptom} | {cause} | {fix} |

## Agent Rules
- DO: {allowed actions}
- DO NOT: {prohibited actions}
- ESCALATE IF: {conditions requiring human}

## Audit Trail
| Field | Value |
|-------|-------|
| Author | {author} |
| Created | {date} |
| Last tested | {date} |
| Last modified | {date} |
