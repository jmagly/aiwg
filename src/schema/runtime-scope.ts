import { createDiagnostic, SCHEMA_DIAGNOSTIC_CODES } from './diagnostics.js'
import type { SchemaDiagnostic, SchemaDomainManifest } from './types.js'

/** Explicit runtime roots; checkout governance remains the default. */
export interface RuntimeSchemaScope {
  ids?: readonly string[]
  domains?: readonly string[]
}

/** Select authorities plus declared transitive dependencies, retaining manifests/policies. */
export function scopeRuntimeManifests(
  manifests: readonly SchemaDomainManifest[],
  scope: RuntimeSchemaScope,
  diagnostics: SchemaDiagnostic[],
): SchemaDomainManifest[] {
  const selected = new Set(scope.ids ?? [])
  for (const domain of scope.domains ?? []) {
    const matches = manifests.filter(manifest => manifest.domain === domain)
    if (!matches.length) diagnostics.push(createDiagnostic(SCHEMA_DIAGNOSTIC_CODES.unresolvedDependency, `Unknown runtime schema domain ${domain}`))
    for (const manifest of matches) for (const artifact of manifest.artifacts) selected.add(artifact.id)
  }
  const artifacts = manifests.flatMap(manifest => manifest.artifacts)
  // A queue also terminates dependency cycles. Keep duplicate declarations in the
  // result so the ordinary compiler still diagnoses ambiguous authority claims.
  const queue = [...selected]
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index]!
    const matches = artifacts.filter(artifact => artifact.id === id)
    if (!matches.length) diagnostics.push(createDiagnostic(SCHEMA_DIAGNOSTIC_CODES.unresolvedDependency, `Unknown required runtime schema ${id}`, { artifactId: id }))
    for (const artifact of matches) for (const dependency of artifact.dependencies ?? []) {
      if (!selected.has(dependency.id)) {
        selected.add(dependency.id)
        queue.push(dependency.id)
      }
    }
  }
  return manifests.map(manifest => ({ ...manifest, artifacts: manifest.artifacts.filter(artifact => selected.has(artifact.id)) }))
}
