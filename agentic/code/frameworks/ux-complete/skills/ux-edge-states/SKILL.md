---
name: ux-edge-states
namespace: aiwg
platforms: [all]
description: Per-screen loading, empty, error, offline, permission, partial-success and recovery state inventory.
triggers:
  - ux.edge-states
  - ux edge states
---

# Edge states

AIWG default for `ux.edge-states`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.edge-states.yaml`.

Source: Intent `fortify` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `design-handoff` content states 1.2.0 (Apache-2.0; Copyright Anthropic).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: content-state checklist condensed into this inventory; measurements,
tokens, and motion specs stay with handoff.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own exceptional behavior; copy owns wording and build implements approved states.

## Depth

- **quick**: the states a single screen can actually reach. Mark the others not applicable with a reason.
- **standard**: the screen inventory plus recovery, preserved data, and first-use versus returning.
- **full**: stress the content, volume, time, connectivity, and input method. Record internationalization expansion only when locales are in scope.

## Method

For each applicable state answer three questions: what the person sees, what
they can do, and how they recover or continue. Cover default, empty, loading,
partial, error, success, offline, disabled, and overflow. Empty splits into
first use, no results, cleared, and failed load when those differ.

Specify the trigger, the visible response, the actions still available, and
the data that must survive. Recovery is local when the person can fix input,
a retry when the failure may be transient, and a degraded result when part of
the page can still be used. Destructive or long actions need undo or an
explicit confirm, named here and worded by `ux.copy`. Do not discard in-progress
work on a failed submit.

First use teaches by the first successful task. A tour that explains every
control is a non-goal unless the brief requires it. Loading that may exceed
a few seconds needs a specific status, not a silent spinner. Overflow states
name truncation, wrapping, and the path to the rest of the content.

Disabled controls say why they are unavailable. Offline says what still works.
Partial failure says which regions failed and which did not. Wording, exact
tokens, and implementation stay with copy, visual direction, and build.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
