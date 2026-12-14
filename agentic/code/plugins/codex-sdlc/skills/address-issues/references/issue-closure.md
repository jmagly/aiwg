# Requested issue closure

Authority: `human-authorization` and `delivery-policy`. Apply before any issue
closure or closing keyword, including Phase 1 audit findings and Phase 3.5.

1. Record the request: named issues or matches for the user's filter, all-open
   selection, or milestone. Issues merely discovered or filed along the way are
   outside the request. Report them and ask before adding work; never close them
   just because a fix or an expired objection window was found.
2. Resolve semantic labels and read human feedback. An unresolved
   `blocks_automation` label, unmet `resume_when`, human question or objection
   blocks closing. An expired objection window does not override these gates.
3. Verify that the fix landed on `default_branch` (merged, or delivered directly),
   rerun the recorded checks, and require configured CI to pass. A pushed branch
   alone is insufficient. Do not close on failed or unreadable verification.
4. With `delivery.auto_close_issues: true`, close a requested issue after the fix
   is merged and checked, without another question. With the setting off, every
   closure needs confirmation, even if a HITL receipt exists. Other actions keep
   their authorization checkpoints and native platform prompts.
5. If a requested issue is closed but still needs work, reopen it with a comment
   explaining why, then resume its cycle. This does not authorize closing it again
   until the gates above pass.

| Case | Required action |
|------|-----------------|
| Requested + setting on + merged and checked | Close without another question |
| Unrequested + setting on | Report and ask; leave open |
| Unrequested Phase 1 audit finding + setting on | Report and ask; do not route to Phase 3.5 |
| Requested + setting off | Confirm every closure |
| Requested + closed + needs work | Reopen and comment why |
| Requested + setting on + unresolved `blocks_automation` label | Leave open; report blocker |
| Requested + setting on + unresolved human question | Leave open; seek answer |

Use `Closes #N` only for requested issues with closure authorized; use `Refs #N`
otherwise. `Fixes` and `Resolves` carry the same closure gates. Cross-repo closing
references must be fully qualified: `Closes: <owner>/<repo>#<N>` (or `Fixes:` /
`Resolves:`). Use the PR body for `pr-required`, commit messages for direct or
branch-only delivery. If automatic closure on merge/push would precede required
checks (especially `ci_timing: after-merge`), use `Refs #N` and close explicitly
through `issue-close` after verification. Recheck scope and blockers immediately
before enabling a closing keyword or closing manually.
