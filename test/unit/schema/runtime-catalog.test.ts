import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadSchemaCatalog, SchemaResolver, SchemaValidator } from '../../../src/schema/index.js'
import type { SchemaArtifact, SchemaDomainManifest } from '../../../src/schema/index.js'

let scratch: string
let root: string
let manifest: SchemaDomainManifest
const id = (name: string) => `https://example.test/${name}`
const digest = (bytes: string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
function save() {
  writeFileSync(join(root, 'schemas/catalog/catalog.json'), JSON.stringify({ schemaVersion: '1', domains: [manifest] }))
}
function load(runtime = true) {
  save()
  return loadSchemaCatalog({ rootDir: root, ...(runtime ? { runtimeScope: { ids: [id('seed')] } } : {}) })
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'aiwg-runtime-catalog-'))
  root = join(scratch, 'package')
  mkdirSync(join(root, 'schemas/catalog'), { recursive: true })
  const artifacts = ['seed', 'dependency', 'leaf', 'unrelated'].map((name): SchemaArtifact => {
    const schema = JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: id(name),
      ...(name === 'seed' ? { $ref: id('dependency') } : name === 'dependency' ? { $ref: id('leaf') } : { type: 'string' }) })
    writeFileSync(join(root, `schemas/${name}.json`), schema)
    return { id: id(name), logicalName: name, version: '1', format: 'json-schema',
      dialect: 'https://json-schema.org/draft/2020-12/schema', lifecycle: 'active', owner: { id: 'test' },
      authority: { kind: 'canonical', path: `schemas/${name}.json` }, digest: digest(schema),
      ...(['seed', 'dependency'].includes(name) ? { dependencies: [{ id: id(name === 'seed' ? 'dependency' : 'leaf') }] } : {}),
      projections: [{ kind: 'types', path: `src/${name}.ts` }] }
  })
  manifest = { schemaVersion: '1', domain: 'test', owner: { id: 'test' }, artifacts }
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

describe('explicit runtime schema scope', () => {
  it('loads only required authorities and transitive dependencies, without checkout projections', () => {
    rmSync(join(root, 'schemas/unrelated.json'))
    const loaded = load()
    expect(loaded.diagnostics).toEqual([])
    expect(loaded.valid).toBe(true)
    expect(loaded.catalog!.entries.map(entry => entry.artifact.logicalName).sort()).toEqual(['dependency', 'leaf', 'seed'])
    const validator = new SchemaValidator(new SchemaResolver(loaded.catalog!), { rootDir: root })
    expect(validator.validate(id('seed'), 'valid').valid).toBe(true)
    expect(validator.validate(id('seed'), 42).valid).toBe(false)
  })

  it('supports a governed domain scope with its full dependency closure', () => {
    save()
    const loaded = loadSchemaCatalog({ rootDir: root, runtimeScope: { domains: ['test'] } })
    expect(loaded.valid).toBe(true)
    expect(loaded.catalog!.entries).toHaveLength(4)
  })

  it.each(['seed', 'dependency', 'leaf'])('rejects missing, escaping, and corrupt authority %s', name => {
    const artifact = manifest.artifacts.find(item => item.logicalName === name)!
    const path = join(root, artifact.authority.path!)
    const bytes = readFileSync(path, 'utf8')
    rmSync(path)
    expect(load()).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'SCHEMA_PATH_MISSING', artifactId: id(name) })]) })
    writeFileSync(path, bytes + '\n')
    expect(load()).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'SCHEMA_DIGEST_MISMATCH', artifactId: id(name) })]) })
    artifact.authority.path = '../outside.json'
    expect(load()).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'SCHEMA_PATH_OUTSIDE_ROOT', artifactId: id(name) })]) })
  })

  it('rejects symlink escapes even when the bytes match', () => {
    const artifact = manifest.artifacts[0]!
    writeFileSync(join(scratch, 'outside.json'), readFileSync(join(root, artifact.authority.path!)))
    symlinkSync(scratch, join(root, 'schemas/outside'), 'dir')
    artifact.authority.path = 'schemas/outside/outside.json'
    expect(load()).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'SCHEMA_PATH_OUTSIDE_ROOT' })]) })
  })

  it('rejects unknown requested ids and unresolved transitive dependencies', () => {
    manifest.artifacts = manifest.artifacts.filter(item => item.logicalName !== 'leaf')
    expect(load()).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'SCHEMA_DEPENDENCY_UNRESOLVED' })]) })
    manifest.artifacts = []
    expect(load().valid).toBe(false)
  })

  it('keeps projection digest checks exclusive to checkout governance', () => {
    mkdirSync(join(root, 'src'))
    for (const artifact of manifest.artifacts) {
      const projection = artifact.projections![0]!
      writeFileSync(join(root, projection.path), 'changed projection')
      projection.digest = digest('original projection')
    }
    expect(load().valid).toBe(true)
    const governed = load(false)
    expect(governed.valid).toBe(false)
    expect(governed.diagnostics.filter(item => item.code === 'SCHEMA_DIGEST_MISMATCH')).toHaveLength(4)
  })

  it('retains policies and terminates cyclic dependencies across domains', () => {
    manifest.artifacts[2]!.dependencies = [{ id: id('seed') }]
    const dependencyDomain = { ...manifest, domain: 'dependency-domain', artifacts: manifest.artifacts.splice(1, 2) }
    writeFileSync(join(root, 'schemas/catalog/catalog.json'), JSON.stringify({
      schemaVersion: '1', domains: [manifest, dependencyDomain],
    }))
    const loaded = loadSchemaCatalog({ rootDir: root, runtimeScope: { ids: [id('seed')] } })
    expect(loaded.valid).toBe(true)
    expect(loaded.catalog!.entries).toHaveLength(3)
    expect(loaded.catalog!.entries.find(entry => entry.artifact.id === id('leaf'))!.domain).toBe('dependency-domain')
  })

  it('keeps default governance checks for projections, authorities, and digests', () => {
    rmSync(join(root, 'schemas/unrelated.json'))
    writeFileSync(join(root, 'schemas/leaf.json'), '{}')
    const loaded = load(false)
    expect(loaded.valid).toBe(false)
    expect(loaded.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'SCHEMA_PATH_MISSING', path: 'src/seed.ts' }),
      expect.objectContaining({ code: 'SCHEMA_PATH_MISSING', path: 'schemas/unrelated.json' }),
      expect.objectContaining({ code: 'SCHEMA_DIGEST_MISMATCH', path: 'schemas/leaf.json' }),
    ]))
  })
})
