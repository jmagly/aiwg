# Strict approval invariants

Native capture sorts and deduplicates the canonical project and policy-layer
workspace paths. The exact ordered `workspace:` targets become part of the
signed grant body and compact approval payload. Readers reject missing, extra,
duplicate or reordered v3 workspace targets. Historical v1/v2 grants compare
their exact sets canonically without rewriting their signed bytes. Live durable and role matching and
local bundle verification require equality with the current layers. Offline
bundle callers supply the governing `workspaces` explicitly; omitting the array
means the single `workspace` only. Adding or removing an ancestor config ends
matching, even if the remaining policy content is unchanged.

Enrollment runs the actual capture preparation and seal checks for every
independent tuple against the candidate authority and live policy layers.
Preparation resolves the real routine provider and active keyring identity, so
missing keys, selector mismatches and scope mismatches refuse activation. It
never signs, saves no grant and leaves no
replayable capture handle. Both the generic signing boundary and native recorder
refuse signing from this prospective context. An unsealable tier refuses with
`STRICT_CAPTURE_PREFLIGHT_FAILED`, identifying its principal, tier and reason.
The transaction repeats the preflight on authorization, commit and recovery.

Routine and approval keys have different authority. Every strict approval key
must differ from routine providers across all registered projects and from all
historical keyring entries. Emergency approval keys also differ from every
independent ordinary approval and root member. Legacy-bound tuples retain their
shared-key compatibility. Registry-wide validation enforces visible provider/tuple
separation without reading mutable project keyrings. Enrollment and commit
authenticate every registered project's keyring chains and name any unreadable
project before activation; issuance checks the issuing project's routine history.
Unrelated keyring damage does not stop registry reads or routine signing.

Format floors are enforced, rather than informational: registry validation
requires floors at least as high as the approval policy implies for every
bound subsystem. Strict policy implies grant v3, bundle v2 and record v2.
Transactions refuse any downgrade. Grant authority also reads the grant floor;
negative revocations continue to work below positive-authority floors.

Archive processing records only proved approval authority. A v3 record must
verify its compact proof with the pinned tuple before its approval SPKI can be
permanently blocked. An unverifiable proof marks only that record uncertain
(`approval-proof-unverified`) for native reapproval. Claimed key identifiers
alone never add blocked keys.

Writer inventory reads process argv before executable identity. Only AIWG
entry points become candidates; unrelated processes do not need readable exe
links or understood Node flags. A same-user unreadable argv remains uncertain
and refuses with its PID. Candidate identity/version failures also name the
PID. Generated inline hooks must match the product's exact structural template
and deployed script digest; arbitrary inline AIWG references refuse as ambiguous.

Generated hooks resolve inherited or explicit `AIWG_ROOT`, or the real AIWG bin
on PATH, and import that runtime directly. Their inventory follows the same
selection without applying the ordinary launcher's channel redirect.
