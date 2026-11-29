---
name: ux-live-verify
namespace: aiwg
platforms: [all]
description: Verify a running UX page through browser-control with inspected breakpoint screenshots, keyboard paths, WCAG 2.2 AA axe scans, console errors and reduced motion. Publish stage 6 evidence and handoff blockers.
triggers:
  - verify this page live
  - live ux check
  - run the accessibility scan on
  - screenshot this page at breakpoints
---

# UX Live Verify

Stage 6 of `flow-ux-studio`, implementing `ux.a11y-live`. Design-time
`ux.a11y-design` remains a separate concern. Inputs: target URL, owning project,
run slug and optional named keyboard flows. Test every explore direction.

## Bound rules and preflight

Load `browser-control-safety`, `artifact-output-policy` and `native-ux-tools`
with `aiwg show rule <name> --body`. Stop if required rules cannot load.
The browser rule's canonical source is
`$AIWG_ROOT/agentic/code/addons/browser-control/rules/browser-control-safety.md`.
Resolve `aiwg artifacts path --json --check-write`; evidence belongs under
`<artifact_root>/ux/<slug>/`, product changes in the owning repository.

Discover `browser-driver` from the existing `browser-control` addon. Inspect
the actual callable tools; addon installation alone does not establish a driver.
Route **all** URLs, including local previews, through its authorization and
audit boundaries. Honor origin allow-lists, sensitive-action gates, sanitized
activity logging and cleanup; do not read tokens or authenticated storage.
Use origin-only URLs in reports and logs. Authorize redirects and any new
origins before navigation; stop on an unapproved redirect. Do not use denied
browser tools or enable unrestricted file access to bypass this boundary.

When the configured MCP browser is unavailable or an extension has no connected
tab, use an already project-installed Playwright library and browser in an
isolated **headless** session through browser-control. Do not install packages
or download a browser implicitly. Document the driver and mode actually used.
If neither driver works, write an **incomplete** result with `Blocking: browser
driver unavailable`, give `browser-setup` / `browser-doctor` remediation and stop.
Never infer a pass from static HTML, screenshots supplied by a builder, a
missing extension tab, or a driver timeout.

## Live checks

1. Start console-error and uncaught-error capture before navigation; collect
   again after all interactions. Preserve sanitized details in the evidence.
2. At widths **375, 768 and 1280**, height 900, save full-page screenshots to
   `shots/<width>.png`. **Open and look at every screenshot**, using the host's
   image viewer. Record a visual observation for each: overflow, overlap,
   clipping, misplaced mobile/desktop controls and target sizing. A screenshot
   path alone does not establish inspection. A layout break blocks handoff.
3. At 1280, Tab and Shift+Tab through all controls; compare reached controls
   with the rendered control inventory. Check visible focus, reading order,
   traps, Escape/dialog dismissal and every requested keyboard flow, including
   arrow navigation for composite widgets. Record focus trace and observations.
   A bounded walk that runs out of steps is incomplete. Traps and unreachable
   controls block handoff. A reviewer must check visual focus, not merely the
   existence of `:focus-visible` in the DOM.
4. Run axe-core using [the loading strategy](references/axe-strategy.md).
   Include WCAG 2 A/AA, 2.1 A/AA and 2.2 AA tags. Record version/source, rule,
   severity, affected targets and counts; unresolved axe `incomplete` checks
   require review and leave verification incomplete. Critical/serious findings
   block handoff. Moderate/minor findings stay in the report with repair owners.
5. Emulate `prefers-reduced-motion: reduce`, verify the media query applied,
   and visually inspect remaining animations/interactions. Record ignored
   reduced-motion preferences as failures; no motion is a reviewed pass with
   that observation. If emulation or review is unavailable, mark incomplete.
6. Close the session created for verification on success **and** failure;
   do not close unrelated operator tabs. Capture cleanup failures as gaps.

## Executable support and result contract

Browser-control owns reusable runner and Playwright adapter modules at
`$AIWG_ROOT/agentic/code/addons/browser-control/scripts/ux-live-verify.mjs` and
`ux-playwright-driver.mjs`. See
`$AIWG_ROOT/docs/frameworks/ux-complete/live-verification.md` for their calling
contract. MCP hosts perform the same checks through `browser-driver` with its
discovered tools; UX instructions do not depend on host tool prefixes.

Write the result table to `06-verify.md`. The helper writes `live-verify.md`
and `live-verify.json`; merge its section into the stage record, preserving
critique/design review and replacing earlier live results. Keep exactly **one
aggregate `Blocking:` line** in stage 6. Preserve blockers from other reviews;
use `none` only when every required review and live check passed. The
`ux-handoff-index` consumes that line; missing evidence is also a blocker.

```markdown
## Live verification: <origin> (<date>)
Driver: <actual driver / MCP or headless>
Status: passed | failed | incomplete

| Check | Result | Details |
|---|---|---|
| Console errors | pass/fail/incomplete | count and sanitized evidence |
| 375 layout | pass/fail/incomplete | shots/375.png and visual observation |
| 768 layout | pass/fail/incomplete | shots/768.png and visual observation |
| 1280 layout | pass/fail/incomplete | shots/1280.png and visual observation |
| Keyboard | pass/fail/incomplete | trace, focus/order, traps, reachability, Escape |
| axe-core WCAG 2.2 AA | pass/fail/incomplete | source, counts, rules and targets |
| Reduced motion | pass/fail/incomplete | emulation and visual observation |

Blocking: <all blockers and evidence gaps, or none>
```

Return failures to stage 5; after two failed repair rounds stop with evidence.
Review-only reports findings without editing product code. Axe covers automated
checks, not full WCAG conformance or a manual screen-reader review.
