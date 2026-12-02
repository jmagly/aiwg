# Fortemi Core Prebuilt Indices

AIWG release packages emit a compact prebuilt Fortemi Core index for the `framework`
graph:

```text
prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json
prebuilt/fortemi-core/framework/manifest.json
```

The manifest records the graph, schema, generated timestamp, item count,
privacy classification, and SHA-256 checksum.

This prebuilt export is the compact metadata/capability projection used so
framework discovery can work from the npm distribution without shipping the full
framework source body corpus. General source frontmatter is removed during
compaction, except for the allowlisted `search.frontmatter.aiwg_script` field.
That normalized declaration is runtime-critical: it preserves the entrypoint,
runtime, working-directory policy, and argument hint needed by `aiwg run skill`
when discovery is using only the packaged index.

The package storage schema is `aiwg.fortemi.prebuilt.export.v3`. The historical
`aiwg-fortemi-index-v2.json` filename stays stable for release descriptors and
cache paths. `manifest.export_schema_version` identifies the bytes on disk.
A shared `strings` array stores repeated string values once; `{"$s": index}`
references replace those values anywhere inside `items`. This includes repeated
summary/text/search descriptions, source/provenance paths, relationship targets,
and SKOS concept identifiers. Keys, ordering, numbers and unique text stay intact.
Literal objects containing `$s` or `$o` keys are escaped as `{"$o": object}`.
References must be safe nonnegative integers inside the string table bounds.

The transition reader in `src/artifacts/fortemi-core-compact.ts` accepts both the
old `aiwg.fortemi.index.export.v2` shape and package v3, expanding v3 to the exact
v2 projection before discovery, metadata, dependency and search consumers run.
The general export/sync format and Fortemi API remain v2. To migrate an old
prebuilt artifact, run `npm run release:fortemi-index`; no user cache rewrite is
needed. External readers of package v3 must expand it before using the Fortemi
API. The signed resource reader validates checksums against stored bytes before
passing the expanded projection to consumers.

`aiwg index discover ... --graph framework` first uses a valid local cache under
`.aiwg/.index/fortemi-core/`. If no compatible local framework cache exists, it
falls back to the packaged prebuilt framework index.

The experimental web-backed `discover` flow downloads the signed release
`prebuilt/fortemi-core/framework/manifest.json` and
`prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json` artifacts, verifies
signatures, and caches the result using the manifest digest key used by that web
slice.

The older `fortemi` storage backend in `.aiwg/storage.config` remains an alpha MCP
persistence adapter and is deprecated for discovery/search routing.

`AIWG_FORTEMI_CORE_LIVE` is a legacy test-only placeholder retained in historical
migration evidence. It does not contact Fortemi, supply credentials, or enable a
live-server gate. Do not use it for qualification. Live MCP storage qualification
uses `AIWG_FORTEMI_LIVE_URL` and the read-only-by-default contract documented in
[`storage/backends/fortemi.md`](storage/backends/fortemi.md).

Regenerate the release artifact before packing:

```bash
npm run release:fortemi-index
```

`npm pack` runs this automatically through `prepack`. Local rebuilds are still
required when querying project/codebase graphs, when source-body/fulltext
fidelity matters, or when the operator needs a private framework cache with
locally modified corpus content:

```bash
aiwg index build --graph framework --force
aiwg index sync --graph framework
```

Release-gate discovery expectations live in
`test/fixtures/artifacts/release-discovery-matrix.json`. When adding or
renaming capabilities, add a matrix case with the user-facing query phrase,
expected artifact path/type, and an acceptable rank window.

CI runs the same release gate through:

```bash
npm run ci:fortemi-index
```

That command validates the query matrix against local and Fortemi Core backends,
runs `npm pack` through `prepack`, verifies the prebuilt export and manifest are
included in the npm tarball, checks manifest checksum/schema and size ceiling,
and confirms Fortemi-backed discovery can answer from the packaged fallback with
an empty local cache. It also compares source script declarations with packaged
records and executes representative script-bearing skills by both canonical name
and stable artifact ID from a production-only tarball install.

The npm tarball allowlist includes the top-level `prebuilt/` directory, and the
publish workflows run the Fortemi package verification before publishing. That
keeps the generated index, manifest checksum, and fallback query behavior part of
the release package gate instead of a local-only smoke test.

The general install-size budget includes this intentional distro payload because
operators previously paid the same cost by building the framework index locally.
The Fortemi package gate still enforces a separate prebuilt export size ceiling so
unrelated corpus growth does not silently bloat releases.

Discovery tie-breaks are deterministic. Equal-score default framework results
prefer canonical `frameworks/`, `addons/`, and `extensions/` source paths over
`plugins/` mirror copies, then sort by artifact type, name/title, and path.

The package lint prints bytes for every item field and bundle, including each
bundle's item count, mean/max item bytes and field breakdown. The shared string
table is reported separately rather than charged repeatedly to each bundle;
item totals exclude that table and JSON framing. The default export ceiling is
12,000,000 bytes. Override `AIWG_FORTEMI_PREBUILT_MAX_BYTES` for an explicit gate
experiment. Package-wide install budgets are independent of this export ceiling.
