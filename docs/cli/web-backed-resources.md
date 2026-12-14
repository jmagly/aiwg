---
audience: agent-operator
publication: agent-reference
stable_id: aiwg.agent-reference.web-resources
---

# Web-Backed AIWG Resources

> **Audience: agents, scripts, and advanced operators.** General users should
> ask their agent to load a verified signed asset and follow
> [Signed Web Resources](../install/web-backed-resources.md).

**Status**: Beta / framework discovery and lookup

AIWG has a beta implementation for web-backed resource loading. The
full `aiwg` distribution continues to default to its bundled local corpus. The
lightweight `@aiwg/cli` distribution defaults to the signed `stable` web
channel because it intentionally does not bundle that corpus.

Operator workflows remain command-driven and unchanged. Source selection is
automatic for the normal package choice and can be overridden per call.

Release artifacts are hosted at `releases.aiwg.io` (not `aiwg.io/resources`),
and the public AIWG website remains separate.

## Lightweight CLI Distribution

Web-backed use does not require the full npm corpus package. Install the
CalVer-locked CLI package instead:

```bash
npm install --global @aiwg/cli@latest
aiwg discover "architecture evolution"
aiwg show skill architecture-evolution
```

`@aiwg/cli` and `aiwg` always publish with the exact same AIWG CalVer. The npm
package version selects CLI behavior; `--aiwg-version` independently selects
the signed resource release for a call. The CLI package contains executable
and API code only. It does not contain the default framework/addon corpus. Both
the installed executable and the package's exported CLI API apply the same
default, without project configuration.

## Updating the lightweight CLI

Run `aiwg refresh --provider claude` or `aiwg update --provider claude` to update
`@aiwg/cli` through its recorded npm executable, then re-deploy your project.
The stable channel installs `@aiwg/cli@latest`; `--channel next`,
`--channel nightly`, and `--version <version>` choose another program release.
After installation, the new release takes over the rest of the command.

Signed resources refresh separately after the program update. If the resource
channel is unavailable or returns HTTP 401, AIWG prints one notice and keeps
cached resources. That alone does not fail the program update.

Older installations use this same flow. If AIWG cannot find the npm that manages
this copy, it exits non-zero and prints the exact npm command to run, for
example `npm install --global @aiwg/cli@latest`.

`@aiwg/cli` 2026.12.5 and earlier cannot update themselves. Run that command once
to move to a newer release; after that, `aiwg refresh` keeps it up to date.

If the program update fails, AIWG still tries to re-deploy the installed version,
reports “Refresh incomplete”, and exits non-zero. Use `refresh --skip-update` or
`update --skip-check` when you only want to re-deploy the installed version.

## Relocating Project AIWG Artifacts

AIWG project artifacts do not have to live at `./.aiwg`. Maintainer checkouts
can point AIWG at a renamed or external artifact directory:

```bash
export AIWG_ARTIFACTS_PATH=../aiwg-web-release-ops/corpus/.aiwg
aiwg config show --project
```

This is the local bridge for AIWG's own private SDLC corpus. See
[Private AIWG Corpus](../development/private-aiwg-corpus.md) for maintainer
setup.

## Source Modes

| Mode    | Behavior                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------- |
| `local` | Use installed/project-local resources only. This is the default for the full `aiwg` package.    |
| `web`   | Resolve resources from versioned, signed release-host bundles with cache and integrity checks.  |
| `auto`  | Prefer local resources when present; otherwise fall back to web-backed resources.               |

For `discover` and `show`, `@aiwg/cli` selects `web` and the signed `stable`
channel when no source/version flags are supplied. Explicit
`--resource-source local|web|auto` and `--aiwg-version` values always win.

First-party resource reads use logical IDs such as
`aiwg://frameworks/sdlc-complete/skills/example/SKILL.md`,
`aiwg://addons/aiwg-utils/skills/address-issues/SKILL.md`, and
`aiwg://core/agents/personas/root-agent.md`. The resolver maps those IDs to
installed local paths, signed web raw-resource paths, or local-then-web `auto`
resolution. Project-local artifacts keep their local precedence unless the
caller explicitly selects `--resource-source web`.

## Current Implemented Commands and Flags

`aiwg discover` and `aiwg show` currently support:

- `--resource-source local|web|auto`
- `--aiwg-version <exact-version|range|sha256:digest|channel>`
- `--offline`

Examples:

```bash
aiwg discover "architecture evolution"
aiwg discover "architecture evolution" --resource-source local
aiwg discover "architecture evolution" --resource-source web --aiwg-version stable
aiwg discover "architecture evolution" --resource-source auto --aiwg-version 2026.7.18
aiwg discover "architecture evolution" --resource-source web --offline

aiwg show skill architecture-evolution
aiwg show skill architecture-evolution --resource-source web --aiwg-version 2026.7.18
aiwg show framework sdlc --resource-source web --aiwg-version candidate
aiwg show framework sdlc --resource-source web --offline
```

`aiwg versions` resolves the same signed resource selectors without querying
or printing resource bodies:

```bash
aiwg versions list --json
aiwg versions list --channels stable,latest --json
aiwg versions resolve stable --json
aiwg versions resolve stable --write-lock
aiwg versions show 2026.7.18 --json --pretty
aiwg versions resolve '>=2026.7.18 <2026.8.0' --json
aiwg versions resolve sha256:ef5a7112c593d5df90f7940c315a3d4a3d6d6e2a3bd9c063d87de1e811ad80c1
aiwg versions resolve stable --offline
aiwg versions clean-cache --dry-run
```

Per-call overrides do not mutate project defaults.

### Selector Examples and Status

The current implementation accepts exact AIWG CalVer releases, SemVer ranges,
signed manifest digests, and signed channel names:

```bash
aiwg discover "architecture evolution" --resource-source web --aiwg-version 2026.7.18
aiwg discover "architecture evolution" --resource-source web --aiwg-version '>=2026.7.18 <2026.8.0'
aiwg discover "architecture evolution" --resource-source web --aiwg-version sha256:ef5a7112c593d5df90f7940c315a3d4a3d6d6e2a3bd9c063d87de1e811ad80c1
aiwg discover "architecture evolution" --resource-source web --aiwg-version stable
aiwg discover "architecture evolution" --resource-source web --aiwg-version latest
aiwg discover "architecture evolution" --resource-source web --aiwg-version canary
aiwg discover "architecture evolution" --resource-source web --aiwg-version main
```

The channel name selects a signed channel manifest. Range and digest selectors
select from signed `resources/versions.json` metadata. Every selector resolves
to an immutable version and manifest digest before the CLI reads any resource
bytes.

## Web-Backed `versions`

### Authentication for paid resources

See [Supplying sensitive values](sensitive-values.md) for authentication input
methods, exposure boundaries and release-token migration status.

Use `aiwg auth login` for browser-based authorization-code login with PKCE, or
`aiwg auth login --device` on a headless machine. `aiwg auth status [--json]`
shows account, organization, scopes, plan, access reason, expiry, and the
credential-store location. `aiwg auth logout` revokes the current refresh token
and removes local credentials; `--all` opens account-wide revocation controls.

Credentials use macOS Keychain, Linux Secret Service, or Windows Credential
Manager. A mode-0600 file is available only with `--store file` plus
`--allow-file-store` (or `AIWG_AUTH_ALLOW_FILE_STORE=1`). For legacy automation,
`AIWG_RESOURCE_TOKEN_FILE` (private regular file owned by the current user;
mode 0600 or 0400, no symlinks or extra hard links) takes precedence over
`AIWG_RESOURCE_TOKEN`, and either takes precedence over login credentials.
For `discover`, `show`, `versions`, `use`, and
artifact `index discover`/`index show`, an explicit source takes priority over
all three compatibility sources:

- `--resource-token-interactive`: hidden terminal entry, only when requested
- `--resource-token-stdin`: read one value from a pipe
- `--resource-token-file <path>`: read a private file
- `--resource-token-store <name>`: read a named raw value in the native OS store
- `--resource-token-env <NAME>`: read the named shell variable

When several are supplied, that order applies. An explicit invalid, empty or
missing source errors without falling back, including in headless runs.
Explicit input is read once per invocation before work begins. With no source,
lookup remains optional, never prompts, and offline cache reads skip credential
lookup. `use` applies this bearer to its existing signed release receipt lookup;
these flags do not add web deployment support.
See [Supplying sensitive values](sensitive-values.md) for private-file checks,
store setup and input exposure boundaries.

Tokens are sent only as HTTPS Authorization headers; they are never written to
project configuration, resource locks, URLs, diagnostics, or cache keys.

- `versions list` resolves configured signed channels. By default it probes
  `stable`, `latest`, `canary`, and `main`; `--channels stable,latest` narrows
  the channel set.
- `versions resolve <selector>` prints the immutable version, manifest digest,
  release URL, cache directory, and Fortemi Core descriptor digests for an exact
  CalVer, SemVer range, manifest digest, or channel selector.
- `versions show <selector>` resolves the selector and adds the verified
  manifest summary, including schema, compatibility metadata, bundle count, and
  file count.
- `--json`, `--pretty`, and `--offline` are supported.
- `resolve` and `show` can write `.aiwg/resources.lock.json` with
  `--write-lock`.
- `clean-cache` removes unlocked release generations from the verified user
  cache. It preserves lockfile-pinned versions unless `--force` is supplied.
- The command uses the same trust root, cache root, release host, channel
  rollback protections, and manifest-signature verification as `discover` and
  `show`.

## Project Resource Lockfile

`aiwg versions resolve <selector> --write-lock` and
`aiwg versions show <selector> --write-lock` write the resolved immutable web
resource state to `.aiwg/resources.lock.json`. The path honors
`AIWG_ARTIFACTS_PATH` and `.aiwg-location`, so projects with a relocated AIWG
artifact root keep the lockfile beside `aiwg.config`.

The lockfile schema is `aiwg.resources-lock/v1`:

```json
{
  "schemaVersion": "aiwg.resources-lock/v1",
  "generatedAt": "2026-07-24T12:00:00.000Z",
  "resources": {
    "framework": {
      "source": "web",
      "selector": "stable",
      "selectorKind": "channel",
      "version": "2026.7.18",
      "manifestUrl": "https://releases.aiwg.io/resources/2026.7.18/manifest.json",
      "baseUrl": "https://releases.aiwg.io",
      "manifestSha256": "ef5a7112c593d5df90f7940c315a3d4a3d6d6e2a3bd9c063d87de1e811ad80c1",
      "channelSequence": 1,
      "fortemiCore": {
        "manifestSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "manifestSize": 512,
        "exportSha256": "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
        "exportSize": 123456
      },
      "descriptorCount": 8067,
      "lockedAt": "2026-07-24T12:00:00.000Z"
    }
  }
}
```

This lockfile records reproducible release identity. `aiwg doctor` reports
whether the project has a resource lockfile, which source/selector is pinned,
whether the locked cache generation is warm, and whether cached bytes drift
from the lockfile digests.

## Cache Cleanup

`aiwg versions clean-cache` scans the release-generation cache under
`<cache-root>/releases/<version>/<manifest-sha256>`.

```bash
aiwg versions clean-cache --dry-run --json
aiwg versions clean-cache
aiwg versions clean-cache --force
```

By default, cleanup preserves any generation pinned by
`.aiwg/resources.lock.json` and removes only unlocked generations. `--dry-run`
reports the same `removed` and `preserved` sets without deleting anything.
`--force` makes cleanup eligible to remove locked generations too; use it only
when intentionally discarding the project lock's cached release bytes. Cleanup
does not weaken normal cache reads: every later `discover`, `show`, or
`versions` resolution still re-verifies signed metadata and descriptor digests.

## Doctor Diagnostics

`aiwg doctor` includes a **Web resource cache** section:

- Projects without `.aiwg/resources.lock.json` report informational source-mode
  status: web resources are not pinned for that project.
- Projects with a lockfile report the pinned source, selector, resolved version,
  and manifest digest.
- Missing locked cache generations report a warning with the cache root and a
  warm-cache recovery hint.
- Locked cache bytes that no longer match the manifest or Fortemi Core digests
  report an error and make doctor fail.

### Current query constraints

Web-backed `discover` and `show` currently operate on the `framework` graph and
use the `fortemi-core` backend. Combining `--resource-source web` with another
graph or with `--backend local` fails explicitly. `auto` may use installed
local resources first, but its web fallback has the same constraints.

These restrictions keep web search behavior aligned with the signed,
precomputed Fortemi Core framework export. Project and codebase graphs remain
local because they describe the operator's workspace rather than the published
AIWG corpus.

## Web-Backed `discover`

- `discover` currently uses `--resource-source web|auto` in this slice.
- The web path supports only `--graph framework` and `--backend fortemi-core`.
- Exact version, SemVer range, manifest digest, and channel values are
  supported.
- The CLI downloads the signed release raw/prebuilt artifacts
  (`prebuilt/fortemi-core/framework/manifest.json` and
  `prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json`) and verifies
  signatures before use.
- Cache entries are keyed by exact version plus manifest digest.
- Discovery queries are executed through `@fortemi/core` using cached v2 export data.
- Chunk summaries returned by browser/chat discovery are for navigation only and
  are not a source-of-truth content stream.

## Web-Backed `show`

- `show` for web mode fetches a signed, manifest-committed raw resource.
- The web path supports only the framework graph through the Fortemi Core
  backend.
- The downloaded payload body is verified and cached as bytes.
- Offline runs read only the verified cached body bytes.

## Trust and Local Override

- The trust root is bundled with the CLI and signature verification is mandatory.
- Release manifests are fetched from
  `https://releases.aiwg.io/resources/<version>/manifest.json` and verified
  against the adjacent detached signature before use.
- Channel manifests under `https://releases.aiwg.io/resources/channels/` bind a
  channel name and monotonic sequence to an exact release-manifest digest.
- Manifest descriptors commit every bundle, prebuilt index, and raw resource by
  byte size and SHA-256 digest; cache reads re-check those descriptors.
- `aiwg.resource-manifest/v2` compatibility metadata is required when a v2
  manifest is published, including the minimum compatible CLI version and known
  incompatible CLI ranges.
- Signed test and private hosts can be used with:
  - `AIWG_RESOURCE_BASE_URL`
  - `AIWG_RESOURCE_CACHE_ROOT`
  - `AIWG_RESOURCE_TRUST_ROOT_FILE`
  - `AIWG_RESOURCE_ALLOW_INSECURE_LOOPBACK_HTTP=1`
- `AIWG_RESOURCE_ALLOW_INSECURE_LOOPBACK_HTTP=1` is loopback-only and must only
  be used for local testing.
- Signature verification cannot be disabled.

### Paid and private resources

Paid component channels use the same signed manifests, cache, lockfile, and
deployment commands as public resources. Configure the opaque access token
issued by the AIWG subscription service:

```bash
install -m 600 /dev/null "$HOME/.config/aiwg/resource-token"
# Write the token through your password manager or secret-management tool.
export AIWG_RESOURCE_TOKEN_FILE="$HOME/.config/aiwg/resource-token"
aiwg discover "premium capability" --resource-source web --aiwg-version pro
aiwg use <component> --resource-token-file "$HOME/.config/aiwg/resource-token"
```

For ephemeral automation, `AIWG_RESOURCE_TOKEN` is also supported.
Prefer an explicit source, for example
`--resource-token-file "$HOME/.config/aiwg/resource-token"` or
`--resource-token-store release-production`. The CLI sends it only as an HTTPS
`Authorization: Bearer` header to the configured release origin; it is not
written to the lockfile, cache metadata, command line, or diagnostics.

### HTTP metadata revalidation

The resolver conditionally revalidates cached channel and version-index metadata.
It prefers an ETag and falls back to Last-Modified, requesting identity encoding
so validators remain bound to the bytes that were verified. A `304 Not Modified`
response is accepted only when the corresponding cached payload has already
passed signature and digest verification; HTTP validators never replace the
Ed25519 and SHA-256 trust checks. Missing or inconsistent cache evidence causes
an unconditional fetch and normal verification.

Structured diagnostics report the metadata kind, cache/revalidation outcome,
and recovery action. They intentionally omit release URLs and credentials so
operators can enable them in automation without disclosing access tokens.

### Cross-asset attestation migration

The accepted [cross-asset authenticity
contract](../research/asset-authenticity-and-provenance.md) adds adjacent
DSSE/in-toto sidecars for remotely consumed setup YAML, agentic flows, bundles,
and indices. Signed `aiwg.resource-manifest/v1` and
`aiwg.resource-manifest/v2` descriptors may now declare `mediaType` and an
adjacent `attestation` descriptor containing the sidecar path, exact byte
length, SHA-256 digest, and
`application/vnd.aiwg.artifact-attestation.v1+json` media type. Both manifest
versions remain accepted during migration.

The target public paths are:

- `https://aiwg.io/setup.aiwg.yaml.aiwg-attestation.json`
- `https://aiwg.io/agentic.yaml.aiwg-attestation.json`

The Ed25519-signed channel and release manifests remain mandatory during
migration. The nested attestation descriptor is trusted only after that
signature verifies; an adjacent filename or HTTP `Link`, ETag, Last-Modified,
Content-Type, or Content-Length header is discovery/cache metadata, not
verification evidence. A release descriptor may expose the sidecar to the raw
resource fetcher, but the artifact verifier must still validate the sidecar's
DSSE/in-toto policy before reporting `verified`.

The site publication callback is deliberately downstream of signed web-release
and sidecar emission. It requires the stable channel's monotonic sequence and
signed expiry. The source repository owns the reviewed `agentic.yaml` handoff
manifest. It is not an alias for `setup.aiwg.yaml`: it requires local
verification before delegating to the separately signed setup plan. Release
publication reads both exact files from the signed tag, and CI must not
synthesize either one from examples, mirrors, or another repository.

An inspection UI may show the YAML and verification details in place, but
rendering or copying from the website is never itself proof. Only a local
verifier may report `verified`; unsigned, expired, revoked, stale, mismatched,
and policy-exempt assets remain distinct outcomes.

## Research Basis

The web-backed resource beta is grounded in public AIWG reference notes:

- [REF-067](../references/REF-067-semver-2.md): exact version and immutability
  expectations.
- [REF-068](../references/REF-068-npm-dist-tags-lockfile-integrity.md):
  channel labels, exact resolution, and lockfile integrity.
- [REF-069](../references/REF-069-oci-distribution-spec.md) and
  [REF-070](../references/REF-070-oci-image-spec.md): manifest and descriptor
  patterns for content-addressed distribution.
- [REF-071](../references/REF-071-w3c-subresource-integrity.md): fail-closed
  hash verification for fetched web resources.
- [REF-072](../references/REF-072-the-update-framework.md): secure-update
  metadata, rollback checks, and future threshold-signing direction.
- [REF-073](../references/REF-073-cryptographic-registry-provenance.md),
  [REF-074](../references/REF-074-signing-is-not-enough-provenance-graph.md),
  and [REF-075](../references/REF-075-supply-chain-poisoning-agent-skills.md):
  supply-chain trust boundaries that signatures alone do not close.
- [Cross-asset authenticity and provenance](../research/asset-authenticity-and-provenance.md):
  DSSE/in-toto envelope, asset matrix, publisher lifecycle, verifier states,
  and phased enforcement plan.

The induction tracker for #1855 is
[Web Resource Distribution Acquisition Status](../references/acquisition-status-web-resource-distribution.md).

## Troubleshooting

| Symptom | Meaning | Recovery |
| ------- | ------- | -------- |
| `fetch failed`, timeout, or HTTP error | The release host or network path was unavailable during an online web lookup. | Retry the command, use `--offline` only after a successful warm-cache run, or switch to `--resource-source local`. |
| `Unsupported AIWG resource selector` | The selector is not an exact CalVer release, SemVer range, `sha256:<digest>` manifest selector, or channel name in this beta. | Use an exact version such as `2026.7.18`, a range such as `>=2026.7.18 <2026.8.0`, a manifest digest selector, or a channel such as `stable`, `latest`, `canary`, or `main`. |
| `payload digest does not match`, `signature verification failed`, or descriptor digest errors | Signed metadata or resource bytes do not match the configured trust root and manifest commitments. | Treat as fail-closed. Do not bypass verification; retry with a fresh cache or use local mode while investigating. |
| `offline mode fails closed` or cold-cache errors | The requested release, index, or raw resource is missing from the verified cache, or cached bytes are corrupt. | Run the same command once online without `--offline` to warm the cache, then repeat offline. |
| `compatibility metadata is invalid` or unsupported manifest schema errors | The release manifest is malformed or requires a newer CLI/resource schema contract. | Upgrade the CLI package, then retry. Use local mode if the project must continue before the release-host issue is corrected. |

## Public Contract References

This page is the public operator contract for the web-backed resource beta. The
current source and test coverage live in:

- `src/resources/web-release.ts`
- `test/unit/resources/web-release.test.ts`
- `test/integration/artifacts/web-resource-cli.test.ts`
- `test/integration/cli-package-webmode.test.ts`
- `docs/releases/v2026.7.18-announcement.md`
- `docs/releases/v2026.7.19-announcement.md`

The broader SDLC ADRs and test strategy remain in the project artifact corpus;
public release notes summarize the supported rollout status and default-local
behavior.

## Planned in this Epic but Not Yet Implemented

- Web behavior for `aiwg use`/`aiwg regenerate`.
- Web parity for project/codebase graph operations.
