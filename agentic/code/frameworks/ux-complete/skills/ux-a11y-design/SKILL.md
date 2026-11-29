---
name: ux-a11y-design
namespace: aiwg
platforms: [all]
description: Design decisions and gaps for semantics, contrast, labels, keyboard order, errors, motion and alternatives.
triggers:
  - ux.a11y-design
  - ux a11y design
---

# Accessibility design

AIWG default for `ux.a11y-design`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.a11y-design.yaml`.

Source: Intent `include` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `accessibility-review` 1.2.0 (Apache-2.0; Copyright Anthropic).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: criteria rewritten as design decisions; connector output tables removed.
Design source used WCAG 2.1 AA; this skill also applies the WCAG 2.2 target-size
and focus guidance from Intent. Legal compliance is a human determination.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own design-time review only; ux.a11y-live owns runtime evidence and cannot be replaced by this checklist.

## Depth

- **quick**: one screen. Names, keyboard reach, contrast pairs if values exist, target size, and labels.
- **standard**: the flow. Add reading order, landmarks, focus moves for dialogs, and error identification.
- **full**: add cognitive load, motion, and a remediation order. Still no live pass.

## Method

Review the design, not a claimed audit score. For each issue record the
criterion, who is blocked, and the design change.

- Perceivable: meaningful images have a text alternative; structure is in headings and labels, not only in placement; text contrast is at least 4.5:1 (3:1 for large text) and interface graphics at least 3:1 when values are supplied. Missing values are gaps, not passes.
- Operable: every action works by keyboard in an order that matches the visual order; focus is visible; dialogs trap focus and restore it on close; targets are at least 24 by 24 CSS pixels, 44 by 44 for primary touch actions, with space between them. A gesture has a single-pointer alternative.
- Understandable: focus does not change context by itself; errors name the field and the correction; labels are visible, not placeholder-only.
- Robust: each control has an accessible name, role, and value. Specify them for the builder; do not claim the code already exposes them.

Note plain language, consistent interaction, and visible progress on
multi-step flows. Specify reduced motion when the direction includes
animation. An automated scan, if one was supplied, is evidence of what it
caught. It is not a live pass and it does not retire this review.

Order fixes by who is blocked from the primary task. Record the runtime
checks `ux.a11y-live` still has to run.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
