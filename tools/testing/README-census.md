# Runner ownership census

`npm run lint:test-registration` extends the existing registration gate with a
Git-wide census. It enumerates tracked and nonignored new files with NUL-safe
Git output, parses all JS/TS source with the registration runner detector, and
reconciles discovery against literal package scripts and CI steps. It never
executes test bodies and writes nothing by default, including in a clean CI
checkout with an unwritable parent. Request an external ledger explicitly:

```sh
npm run lint:test-registration -- --output /absolute/external/ledger.json
```

In-tree destinations and symlink routes into the worktree are rejected. The
inspection APIs are read-only. `writeCensus` requires an explicit output path.
The gate report is separate: `--report test-results/test-registration.json` writes it
for the CI evidence upload and `npm run test:conformance:audit`.
No `../test-results` directory is needed. The ledger retains every file's raw-byte
SHA-256, LF-based line count, tracked/new origin, discovery signals, role, reason
and runner declarations. `generatorBindings` and `populationHash` bind the inputs;
identical inputs produce identical bytes. These are static dispositions;
`reviewStatus: "unreviewed"` never claims whole-source semantic review.

`census-policy.mjs` contains ordered tracker cohort rules, with issue numbers in
the ledger. Only executable tests, fixtures/helpers and test mirrors receive a
cohort. audit-00 (#2317) and audit-13 (#2316) own no files. Tool-local and
agentic/code tests go to audit-10; addon suites under test/ go to audit-01.
Cohort totals report files and lines. Non-tests have null cohort/issue fields.

Exact reviewed boundaries are exported through `config/test-lanes.mjs`. Each
entry carries a role, owner, reason and hashed source evidence. Missing files,
missing owner references and stale evidence fail the gate. These entries never
apply to neighbouring files. The Python native-extension sample is an import
fixture, not a CI-executed pytest suite. The Rust harness is injected into pinned
Fortemi source by its workflow-owned receipt verifier. Cockpit's aggregate smoke
script owns its two aliased smoke harnesses. The dormant executor runner scaffold
is documented in `docs/contracts/conformance.md`; it has hooks but no cases.

Manual owners are reported as `manual`, with no CI execution owner. In addition
to the documented provider and status-display diagnostics, this lane includes:

- `node src/mcp/test-simple.mjs`: standalone stdio MCP diagnostic with eight local
  cases. It spawns `server.mjs`, sends JSON-RPC messages and writes an artifact
  relative to cwd. Run only from a disposable project workspace with the required
  fixture project; its old tool-name assertions need separate semantic review.
  It has no package script or CI invocation. Census never invokes it.

The gate fails on unresolved dispositions, missing/duplicate execution owners,
runner mismatches, stale boundary evidence and existing registration/script/CI
errors. Coverage overlays are reported separately. Static commands/cwd do not
prove execution, registered case identities, coverage, native platform or service
availability. Required live/platform checks remain open until separately run.
