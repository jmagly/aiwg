import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { exportStandard, importStandard } from '../../../src/dataset/standards.js'
import {
  qualifyAdversarialAdapters,
  qualifyCapabilityBinding,
  qualifyCheckpointBoundaries,
  qualifyOfflineMatrix,
  qualifyProvenanceBinding,
  qualifyReplay,
  qualifyStandardsGoldens,
} from '../../../tools/qualification/dataset-local-cells.js'

describe('Dataset Intelligence production-bound conformance cells', () => {
  it.each([
    ['capability negotiation and immutable plan', qualifyCapabilityBinding],
    ['exact replay and idempotency conflict', qualifyReplay],
    ['verified commit and checkpoint boundaries', qualifyCheckpointBoundaries],
    ['zero-network offline cache matrix', qualifyOfflineMatrix],
    ['adversarial adapter controls', qualifyAdversarialAdapters],
    ['record and artifact provenance', qualifyProvenanceBinding],
    ['PROV and OpenLineage golden round trips', qualifyStandardsGoldens],
  ])('%s', async (_name, qualify) => await expect(qualify()).resolves.toBeUndefined())

  it('preserves PROV golden identities, attributes, and relations through the round trip', async () => {
    const document = JSON.parse(await readFile('test/fixtures/dataset/standards/prov-json-20130430.valid.json', 'utf8'))
    const imported = importStandard('w3c-prov-json', '2013-04-30', document)
    const exported = exportStandard('w3c-prov-json', '2013-04-30', imported.value).value as Record<string, unknown>
    for (const field of ['entity', 'activity', 'agent', 'wasDerivedFrom', 'wasGeneratedBy', 'used', 'wasAttributedTo', 'wasAssociatedWith', 'alternateOf']) {
      expect(exported[field], field).toEqual(document[field])
    }
  })

  it('preserves OpenLineage golden execution, dataset identities, and column lineage', async () => {
    const document = JSON.parse(await readFile('test/fixtures/dataset/standards/openlineage-1.0.0.valid.json', 'utf8'))
    const imported = importStandard('openlineage', '1.0.0', document)
    const exported = exportStandard('openlineage', '1.0.0', imported.value).value as Record<string, unknown>
    expect(exported).toMatchObject({
      eventTime: document.eventTime,
      eventType: document.eventType,
      job: document.job,
      run: { runId: document.run.runId },
      inputs: document.inputs.map((item: { namespace: string; name: string }) => ({ namespace: item.namespace, name: item.name })),
      outputs: document.outputs,
    })
    expect(imported.loss.items).toContainEqual(expect.objectContaining({
      category: 'unsupported', sourcePath: '/run/facets/errorMessage',
    }))
  })
})
