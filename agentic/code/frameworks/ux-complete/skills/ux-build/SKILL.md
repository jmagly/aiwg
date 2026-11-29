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

Source: original AIWG guidance. frontend-design is call-only when a registered
provider exposes `frontend-design:frontend-design`. This skill does not copy
or adapt that content. See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own implementation plus component/performance review; no token redesign or live-accessibility pass is implied.

## Depth

- **quick**: implement or review one screen from the approved spec. Review-only never edits the product.
- **standard**: the flow's specified components and states, then the review below.
- **full**: the same build plus a written note of reuse, responsive behavior, and the checks actually run. Explore prototypes use fixture data in the run directory, not production data.

## Method

Require the owning repository and an approved direction or screen spec.
If the run is review-only, do not change product code; review the existing
implementation against the spec and record gaps.

Implement the specified components and states. Match approved tokens and
copy. Do not redesign tokens, layout intent, or information architecture
while building. When something in the spec cannot be implemented, record a
gap and the closest faithful behavior. Explore prototypes stay in the run
directory and use fixtures.

Review before claiming the build:

1. Components reuse the system primitives the audit required.
2. Each specified state exists, including empty, loading, and error when the inventory includes them.
3. Semantics match the control (a button is a button; a heading level matches the outline).
4. Narrow and wide layouts follow the wireframe's region order.
5. Assets and requests are those the screen needs; name any extra fetch or render you could not justify.

Run the project's existing checks. Report the command and the result you
observed. Record changed files. Route live inspection to `ux.a11y-live`.
Never claim a screenshot, a check, or a performance number that was not run.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
