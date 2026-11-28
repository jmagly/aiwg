---
name: ux-build
namespace: aiwg
platforms: [all]
description: Implementation in the owning repository, changed-file list, component/performance review and actual check results.
triggers:
  - ux.build
  - ux build
---

# UI build and review

AIWG default for `ux.build`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.build.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own implementation plus component/performance review; no token redesign or live-accessibility pass is implied.

## Work

1. Require the owning repository and approved direction/screens; review-only never invokes build.
2. Implement specified components and states; explore prototypes use fixture data in the run directory.
3. Review component reuse, semantics, responsive layout, asset weight and unnecessary requests/renders. Run project checks and report actual commands/results.
4. Record changed files and component/performance review findings. Route live inspection to ux.a11y-live; never claim screenshots or checks that were not run.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
