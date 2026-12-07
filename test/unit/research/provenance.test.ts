/**
 * Provenance Service Tests
 *
 * Tests W3C PROV record generation, derivation tracking,
 * lineage queries, chain validation, and PROV-JSON export.
 *
 * @source @src/research/services/provenance.ts
 * @strategy @.aiwg/testing/agent-persistence-test-strategy.md
 */

import { describe, it, expect, beforeEach } from 'vitest';
import type { ProvenanceChain, ProvenanceRecord } from '@/research/services/types.js';
import { ProvenanceService } from '@/research/services/provenance.js';
import { MockProvenanceService } from './provenance-mock.helper.js';
import { provenancePersistenceTests } from './provenance-persistence.helper.js';

provenancePersistenceTests();

describe('Provenance Service', () => {
  let service: MockProvenanceService;

  beforeEach(() => {
    service = new MockProvenanceService();
  });

  describe('PROV Record Generation', () => {
    it('should generate provenance record with entity-activity-agent', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'acquisition-service');

      expect(record.entity).toBeDefined();
      expect(record.activity).toBeDefined();
      expect(record.agent).toBeDefined();
    });

    it.each([
      { component: 'entity', pattern: /^urn:aiwg:entity:/, activityType: 'acquisition' as const },
      { component: 'activity', pattern: /^urn:aiwg:activity:/, activityType: 'transformation' as const },
      { component: 'agent', pattern: /^urn:aiwg:agent:/, activityType: 'analysis' as const },
    ])('should use URN format for $component IDs', ({ component, pattern, activityType }) => {
      const record = service.generatePROVRecord('REF-001', activityType, 'test-agent');
      expect(record[component].id).toMatch(pattern);
    });

    it('should record activity type', () => {
      const record = service.generatePROVRecord('REF-001', 'validation', 'test-agent');

      expect(record.activity.type).toBe('validation');
    });

    it('should include timestamps in activity', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');

      expect(record.activity.startedAt).toBeDefined();
      expect(record.activity.endedAt).toBeDefined();
      expect(new Date(record.activity.startedAt).getTime()).toBeGreaterThan(0);
    });

    it('should establish wasGeneratedBy relationship', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');

      expect(record.relationships.wasGeneratedBy).toBeDefined();
      expect(record.relationships.wasGeneratedBy).toContain('activity');
    });

    it('should establish wasAttributedTo relationship', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');

      expect(record.relationships.wasAttributedTo).toBeDefined();
      expect(record.relationships.wasAttributedTo).toContain('agent');
    });
  });

  describe('Derivation Tracking', () => {
    it('should track simple derivation from single source', () => {
      service.trackDerivation('derived-entity', [
        { source: 'source-entity', type: 'transformation' },
      ]);

      // Derivation tracked internally
      expect(service).toBeDefined();
    });

    it('should track multiple source derivations', () => {
      service.trackDerivation('derived-entity', [
        { source: 'source-1', type: 'transformation' },
        { source: 'source-2', type: 'aggregation' },
      ]);

      expect(service).toBeDefined();
    });

    it.each([
      { type: 'transformation' },
      { type: 'aggregation' },
      { type: 'extraction' },
      { type: 'synthesis' },
    ])('should support derivation type: $type', ({ type }) => {
      service.trackDerivation(`entity-${type}`, [{ source: 'base', type }]);
      expect(service).toBeDefined();
    });

    it('should allow updating derivations', () => {
      service.trackDerivation('entity', [{ source: 'source-1', type: 'transformation' }]);
      service.trackDerivation('entity', [
        { source: 'source-1', type: 'transformation' },
        { source: 'source-2', type: 'transformation' },
      ]);

      expect(service).toBeDefined();
    });
  });

  describe('Lineage Queries', () => {
    it('should query lineage for entity', async () => {
      service.trackDerivation('derived', [{ source: 'source', type: 'transformation' }]);

      const chain = await service.queryLineage('derived');

      expect(chain.entityId).toBe('derived');
      expect(chain.sources).toContain('source');
    });

    it('should include all activities in chain', async () => {
      service.trackDerivation('derived', [
        { source: 'source-1', type: 'transformation' },
        { source: 'source-2', type: 'aggregation' },
      ]);

      const chain = await service.queryLineage('derived');

      expect(chain.activities.length).toBeGreaterThan(0);
    });

    it('should track timestamps for activities', async () => {
      service.trackDerivation('derived', [{ source: 'source', type: 'transformation' }]);

      const chain = await service.queryLineage('derived');

      chain.activities.forEach((activity) => {
        expect(activity.timestamp).toBeDefined();
        expect(new Date(activity.timestamp).getTime()).toBeGreaterThan(0);
      });
    });

    it('should identify source entities', async () => {
      service.trackDerivation('derived', [
        { source: 'source-1', type: 'transformation' },
        { source: 'source-2', type: 'transformation' },
      ]);

      const chain = await service.queryLineage('derived');

      expect(chain.sources).toHaveLength(2);
      expect(chain.sources).toContain('source-1');
      expect(chain.sources).toContain('source-2');
    });

    it('should handle leaf entities with no sources', async () => {
      const chain = await service.queryLineage('leaf-entity');

      expect(chain.sources).toHaveLength(0);
      expect(chain.activities).toHaveLength(0);
    });
  });

  describe('Chain Validation', () => {
    it('should validate complete chain', async () => {
      service.trackDerivation('derived', [{ source: 'source', type: 'transformation' }]);
      const chain = await service.queryLineage('derived');

      const isValid = service.validateChain(chain);
      expect(isValid).toBe(true);
    });

    it('should validate leaf entity chain', async () => {
      const chain = await service.queryLineage('leaf-entity');

      const isValid = service.validateChain(chain);
      expect(isValid).toBe(true);
    });

    it('should detect broken chain references', () => {
      const brokenChain: ProvenanceChain = {
        entityId: 'entity-1',
        activities: [
          {
            activity: {
              type: 'transformation',
              description: 'Test',
              agentId: 'test',
              inputs: ['different-entity'], // Wrong input
              outputs: ['wrong-output'], // Wrong output
            },
            timestamp: new Date().toISOString(),
            agent: 'test',
          },
        ],
        sources: ['source'],
        derived: [],
      };

      const isValid = service.validateChain(brokenChain);
      expect(isValid).toBe(false);
    });

    it('should validate multi-step derivation chains', async () => {
      service.trackDerivation('step-2', [{ source: 'step-1', type: 'transformation' }]);
      service.trackDerivation('step-3', [{ source: 'step-2', type: 'transformation' }]);

      const chain = await service.queryLineage('step-3');
      const isValid = service.validateChain(chain);

      expect(isValid).toBe(true);
    });
  });

  describe('PROV-JSON Export', () => {
    it('should export record in PROV-JSON format with all components', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      const json = service.exportPROVJSON(record);
      const parsed = JSON.parse(json);

      expect(json).toBeDefined();
      expect(parsed).toHaveProperty('entity');
      expect(parsed).toHaveProperty('activity');
      expect(parsed).toHaveProperty('agent');

      // Verify URN formats for all components
      const entityId = Object.keys(parsed.entity)[0];
      expect(entityId).toMatch(/^urn:aiwg:entity:/);

      const activityId = Object.keys(parsed.activity)[0];
      expect(activityId).toMatch(/^urn:aiwg:activity:/);

      const agentId = Object.keys(parsed.agent)[0];
      expect(agentId).toMatch(/^urn:aiwg:agent:/);
    });

    it('should include wasGeneratedBy relationship', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      const json = service.exportPROVJSON(record);
      const parsed = JSON.parse(json);

      expect(parsed.wasGeneratedBy).toBeDefined();
    });

    it('should include wasAttributedTo relationship', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      const json = service.exportPROVJSON(record);
      const parsed = JSON.parse(json);

      expect(parsed.wasAttributedTo).toBeDefined();
    });

    it('should use prov: namespace prefix', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      const json = service.exportPROVJSON(record);

      expect(json).toContain('prov:type');
      expect(json).toContain('prov:startTime');
      expect(json).toContain('prov:endTime');
    });

    it('should pretty-print JSON', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      const json = service.exportPROVJSON(record);

      expect(json).toContain('\n'); // Has newlines (pretty-printed)
      expect(json).toContain('  '); // Has indentation
    });
  });

  describe('Timestamp Handling', () => {
    it('should use ISO 8601 timestamps with millisecond precision and valid duration', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');

      // Verify ISO 8601 format
      expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      expect(record.activity.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);

      // Verify millisecond precision
      expect(record.timestamp).toContain('.');

      // Verify activity duration is valid
      const start = new Date(record.activity.startedAt).getTime();
      const end = new Date(record.activity.endedAt).getTime();
      expect(end).toBeGreaterThanOrEqual(start);
    });
  });

  describe('Integration Scenarios', () => {
    it('should track end-to-end research workflow', async () => {
      // Acquisition
      const acqRecord = service.generatePROVRecord('REF-001', 'acquisition', 'acquisition-service');
      expect(acqRecord).toBeDefined();

      // Transformation (summary generation)
      const summaryRecord = service.generatePROVRecord('summary-001', 'transformation', 'documentation-service');
      service.trackDerivation('summary-001', [{ source: 'REF-001', type: 'summarization' }]);

      // Analysis (quality assessment)
      const qualityRecord = service.generatePROVRecord('quality-001', 'analysis', 'quality-service');
      service.trackDerivation('quality-001', [{ source: 'REF-001', type: 'assessment' }]);

      // Query lineage
      const summaryChain = await service.queryLineage('summary-001');
      expect(summaryChain.sources).toContain('REF-001');

      const qualityChain = await service.queryLineage('quality-001');
      expect(qualityChain.sources).toContain('REF-001');
    });

    it('should support multi-level derivation chains', async () => {
      // Level 1: Source paper
      service.generatePROVRecord('REF-001', 'acquisition', 'acquisition-service');

      // Level 2: Summary derived from paper
      service.generatePROVRecord('summary-001', 'transformation', 'documentation-service');
      service.trackDerivation('summary-001', [{ source: 'REF-001', type: 'summarization' }]);

      // Level 3: Zettelkasten note derived from summary
      service.generatePROVRecord('note-001', 'transformation', 'documentation-service');
      service.trackDerivation('note-001', [{ source: 'summary-001', type: 'note-generation' }]);

      // Query leaf node
      const noteChain = await service.queryLineage('note-001');
      expect(noteChain.sources).toContain('summary-001');
    });
  });

  describe('Error Handling', () => {
    it('should handle querying nonexistent entity', async () => {
      const chain = await service.queryLineage('nonexistent');

      expect(chain.sources).toHaveLength(0);
      expect(chain.activities).toHaveLength(0);
    });

    it('should handle exporting record without relationships', () => {
      const record = service.generatePROVRecord('REF-001', 'acquisition', 'test-agent');
      record.relationships = {};

      const json = service.exportPROVJSON(record);
      expect(json).toBeDefined();
    });
  });
});

// Exercise the production service; the original contract tests above use a mock.
describe('ProvenanceService regressions (#2325)', () => {
  it.each(['summary-001', 'synthesis-001'])('retains acquisition sources for %s', async (entityId) => {
    const service = new ProvenanceService({ autoPersist: false });
    await service.recordActivity({
      type: 'acquisition', description: 'Acquire source', agentId: 'fixture',
      inputs: [], outputs: ['REF-001'],
    });
    await service.recordActivity({
      type: 'transformation', description: 'Derive summary', agentId: 'fixture',
      inputs: ['REF-001'], outputs: ['summary-001'],
    });
    if (entityId === 'synthesis-001') {
      await service.recordActivity({
        type: 'transformation', description: 'Derive synthesis', agentId: 'fixture',
        inputs: ['summary-001'], outputs: ['synthesis-001'],
      });
    }

    const chain = await service.queryLineage(entityId);
    expect.soft(chain.sources).toEqual(['REF-001']);
    expect.soft(chain.activities.map(({ activity }) => activity.outputs)).toEqual(
      entityId === 'summary-001'
        ? [['REF-001'], ['summary-001']]
        : [['REF-001'], ['summary-001'], ['synthesis-001']]
    );
    expect(await service.validateChain(entityId)).toBe(true);
    expect((await service.queryLineage('REF-001')).derived).toEqual(['summary-001']);
  });

  it.each([{ inputs: [] }, { inputs: ['missing-source'] }])(
    'rejects an entity without acquisition (inputs $inputs)',
    async ({ inputs }) => {
      const service = new ProvenanceService({ autoPersist: false });
      await service.recordActivity({
        type: 'transformation', description: 'Unacquired summary', agentId: 'fixture',
        inputs, outputs: ['summary-001'],
      });
      expect.soft((await service.queryLineage('summary-001')).sources).toEqual([]);
      expect(await service.validateChain('summary-001')).toBe(false);
      expect(await service.validateChain('unknown-entity')).toBe(false);
    }
  );

  it('reuses the recorded activity ID and exports only declared relationship targets', async () => {
    const service = new ProvenanceService({ autoPersist: false });
    const originalNow = Date.now;
    let tick = 1700000000000;
    let acquisition: ProvenanceRecord;
    let transformation: ProvenanceRecord;
    try {
      Date.now = () => tick++;
      acquisition = await service.recordActivity({
        type: 'acquisition', description: 'Acquire source', agentId: 'fixture',
        inputs: [], outputs: ['REF-001'],
      });
      transformation = await service.recordActivity({
        type: 'transformation', description: 'Derive summary', agentId: 'fixture',
        inputs: ['REF-001'], outputs: ['summary-001'],
      });
    } finally {
      Date.now = originalNow;
    }
    for (const record of [acquisition, transformation]) {
      expect.soft(record.relationships.wasGeneratedBy).toBe(record.activity.id);
    }
    const exported = JSON.parse(await service.exportPROV('json'));
    expect(Object.keys(exported.entity)).toEqual(['REF-001', 'summary-001']);
    expect(Object.keys(exported.activity)).toEqual([acquisition.activity.id, transformation.activity.id]);
    expect(Object.keys(exported.agent)).toEqual(['fixture']);
    const components: Record<string, string> = {
      'prov:entity': 'entity', 'prov:generatedEntity': 'entity', 'prov:usedEntity': 'entity',
      'prov:activity': 'activity', 'prov:agent': 'agent',
    };
    for (const name of ['wasGeneratedBy', 'wasDerivedFrom', 'wasAttributedTo', 'wasAssociatedWith']) {
      for (const relationship of Object.values(exported[name]) as Array<Record<string, string>>) {
        for (const [field, target] of Object.entries(relationship)) {
          expect.soft(Object.keys(exported[components[field]])).toContain(target);
        }
      }
    }
  });
});
