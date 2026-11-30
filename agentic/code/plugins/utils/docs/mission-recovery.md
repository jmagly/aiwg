# Mission retry context and correction recovery

The existing mission conductor supports optional task dependency recovery. Enable the
new fields with `MissionPlan.recoveryPolicy`:

```json
{
  "version": 1,
  "attemptHistory": true,
  "inputIdentity": true
}
```

At least one cycle must declare `dependsOn`; an empty array declares a root.
Omitting the policy retains the existing ledger bytes, including #4558 dependency
missions. Either feature can be enabled independently. Once enabled, retain it
on resume. These are conductor fields under the existing Mission Protocol v1
schema definitions, registered in the schema catalog; they add no worker protocol
features, transport, store, or CLI command.

## Retry the failed cut

The conductor first drains independent work. A failed task blocks its descendants;
completed siblings remain intact. `authorizeRetry` must still return the existing
host-owned evidence from `prepareWorkerRetry`. The hook receives the repaired cycle
prompt so it can resolve that exact brief. Evidence must include a confirmed
predecessor stop, task binding and resolved health windows. The supervised launcher remains
responsible for enforcing these windows and remaining budgets. One retry per node
is allowed across resumes; history never grants additional attempts.

With `attemptHistory: true`, `recovery.details.history[cycleId]` retains up to three
failed attempts, each with an attempt number, prior error (at most 2048 characters),
and available verifier output (at most 4096 characters). The retry's worker prompt
includes this bounded history as diagnostic data. It is passed through the same
adapter and `runWorker` seam, with unchanged `invocation.retry` authorization.
Failure context is diagnostic, not acceptance or authority. History persists even
when another failure exhausts the retry allowance.

## Resume after a correction

With `inputIdentity: true`, each completed cycle records `inputIdentity`, a SHA-256
hash of its full declared spec (including optional JSON `inputs`), sorted parent
IDs, parent input identities and hashes of stored parent output/verifier results.
Object key order does not affect hashes. File contents are included only when the
host declares their values or digests in `inputs`; there are no implicit read traces.

On resume, a changed spec, declared input, or parent output invalidates that task
and its descendants. For an intentional rerun with the same spec, pass
`recoveryPolicy.corrections: ["cycle-id"]` on that resume. Remove this request on
subsequent resumes unless another correction is intended. Unknown IDs and
corrections without identity tracking or a prior ledger are rejected. Failed
nodes still require the retry gate; a correction cannot reset their allowance.

`recovery.details.stale` records invalidated completed work still awaiting execution;
`invalidated` retains the cumulative set affected by corrections. A plan-only
resume records staleness without executing workers. An executing resume reruns
only the affected cut in dependency order, removing successful cycles from
`stale`. Diamond joins wait for both parents. Unrelated outputs and costs survive;
stale results cannot participate in best-output selection. The prior ledger is
left unchanged. Enabling identity on an older ledger conservatively invalidates
completed work without an identity rather than treating it as current.

## Evidence and limits

REF-3285 (fork() for Agents; arXiv 2026, corpus A−, GRADE MODERATE) reports prompt
repair with failure context fixed 14/18 versus 6/18 for blind retries, and recovery
100% versus 55% for whole replay. Injected failures always cleared on the first
retry, and the results are Claude-family only.

REF-3127 (From Agent Loops to Deterministic Graphs; preprint, GRADE VERY LOW)
reports hash-identity invalidation preserved unrelated work 3/3 versus 0/3 for both
loop baselines, with 382 versus about 11.7k input tokens. It was slower on
intermediate edits (73.6 s versus 31–39 s). The study used two tasks × three
repeats and one model family. These findings motivate the opt-in behavior; they
do not establish general recovery reliability. Read-trace fact propagation and
event-log replay/forking remain out of scope.
