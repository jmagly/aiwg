---
name: ci-assessment-report-template
description: Inventory workflows, runners, secret references, flakes and delivery cost against pipeline rules.
outputKind: ci-assessment-report
aliases:
  - CI assessment report
  - ci pipeline assessment
---

# CI assessment report

## Assessment context

Fill author, date, intake reference/revision, repositories, sample interval,
collection method and exclusions. Distinguish measured, estimated and unavailable
data; assign a collection owner/date for each unknown.

## Workflow and runner inventory

Add one row per workflow; link provider settings where configuration is not in Git.
Record dependency graphs, privileged boundaries, caches and runner image pins.

| Repo / workflow / revision | Triggers / stages | Runner labels / image / capacity | Permissions / isolation / cache | Owner |
|---|---|---|---|---|
| [reference] | [events and graph reference] | [hosted/self-hosted, pinned image, resources] | [settings reference] | [owner] |

## Secret usage inventory (references only)

Map every consumer to its logical secret name and inventory/store reference.
Assess scope, exposure to untrusted jobs, rotation and logging without retrieving
values. Record missing bindings as gaps with owners.

| Workflow / job / environment | Secret name / reference | Scope / rotation owner | Exposure gap / evidence |
|---|---|---|---|
| [consumer] | [logical name, reference] | [policy, owner] | [redacted configuration link or none] |

## Reliability, duration and cost baseline

Fill counts and denominators for the stated interval, including failed attempts.
Define flake classification and preserve first failures; later success never erases
failure history. Record p50/p95 duration, queue time, runner minutes, unit rate,
currency and cost allocation assumptions; use unavailable + collection plan as needed.

| Metric | Sample / source | Baseline | Target / review date | Owner |
|---|---|---|---|---|
| [failure rate, flakes, duration, queue, cost] | [N runs, interval, dashboard/export ref] | [value + unit] | [numeric threshold + date] | [owner] |

## Flake history and causal work

Add one row per recurring failure signature, with seed/runner/dependency context,
root-cause status and regression-test link. Never recommend re-running to green;
open causal repair work when a flake lacks a reproducer or regression coverage.

| Signature / first failed run | Frequency / impact | Reproduction context | Cause / regression evidence | Action / owner / due |
|---|---|---|---|---|
| [redacted link] | [failures / attempts, blocked releases] | [seed, timing, environment] | [known/unknown, test link] | [work item, owner, date] |

## Gaps against existing rules

Assess each named rule below; link the rule and specific configuration/run evidence
rather than copying its text. For every gap give severity, remediation, owner,
due date and blocking/nonblocking disposition.

| Rule | Pass / gap / unknown | Evidence reference | Severity / remediation / owner / due |
|---|---|---|---|
| dev-pipeline-safety | [status] | [evidence] | [action or none] |
| dev-secret-hygiene | [status] | [evidence] | [action or none] |
| dev-idempotent-builds | [status] | [evidence] | [action or none] |
| dev-ci-self-contained | [status] | [evidence] | [action or none] |
| ci-action-pinning | [status] | [evidence] | [action or none] |

## Recommendation and gate decision

Prioritize design work by measured impact and risk. Link the current spec and
rendered/provider drift findings. Record delivery/repository/environment reviewer,
date, revision, decision and owned conditions using the
[assess gate](../flows/gate-criteria-by-phase.md#assess-gate).

## Opt-in profile compliance (#4529)

One row per selected constraint. Status is met, violated, not-expressible or off.
Cite file and line. Do not treat not-expressible as met.

| Constraint | Enforcement | Status | Evidence | Fix |
|---|---|---|---|---|
| [id] | [off/advisory/blocking] | [status] | [file:line or not expressible] | [fix or none] |

## Audit disposition (#4529)

Blocking violations are findings. Advisory violations are recommendations.
Name the constraint id and the fix. List not-expressible rows separately.

## Cost and throughput evidence (#4529)

When history exists, fill runner-minutes per pull request, runner-minutes per
main batch, the share of on-demand capacity, idle-runner time, queue wait and
backpressure inputs (lambda, T, p, r). Unavailable stays unavailable.

## Opt-in recovery backpressure (#4528)

Fill complete observation window, source run/export references, merge count,
qualification samples and recovered culprit count. Report lambda (merges/second),
T (qualification seconds), p (culprits/merges), r (seconds/culprit), lambda*p*r,
alert threshold and n = lambda*T/(1-lambda*p*r). Mark inputs unavailable for
missing/incomplete history and name a collection owner. At load >= 1 report
saturated and n unavailable. Record response owner and next weekly review.
