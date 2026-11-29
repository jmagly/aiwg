# axe-core loading strategy

1. Resolve `axe-core/axe.min.js` and its version from the **owning project's**
   dependencies. Inject those bytes into the authorized page. Do not use an
   unrelated global installation or execute a package install.
2. If unavailable or blocked, optionally load the pinned copy at
   `https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js`.
   This requires network access from the browser to **cdnjs.cloudflare.com**
   and permission under the workspace's network/browser policy. Document the
   network need and selected source. The helper defaults `allowNetworkAxe` to
   **false**; offline tests never enable this path. Never use a floating version.
3. If CSP blocks injection, or neither source can load, capture the rendered
   accessibility tree through the browser-control driver. Review names, roles,
   labels, state and hierarchy; attach findings and a remediation owner.
   Mark the axe result **incomplete**, even if the tree review finds no issues.
   Do not disable CSP or turn off browser safety to obtain a scan.

Run `axe.run(document, {runOnly: {type: 'tag', values:
['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})`.
Capture `violations` and `incomplete`; retain rule id, impact, help, node count
and targets. Critical or serious violations enter stage 6's `Blocking:` line.
Unresolved manual checks and unavailable scans also leave handoff incomplete.
Record remaining findings even when they do not trigger the severity threshold.
