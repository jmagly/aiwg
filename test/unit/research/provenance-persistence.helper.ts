import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProvenanceService } from '../../../src/research/services/provenance.js';
import type { ProvenanceActivity } from '../../../src/research/services/types.js';

// Register real-service checks alongside the retained legacy model cases.
export function provenancePersistenceTests(): void {
  describe('ProvenanceService production persistence and export', () => {
    let recordsDir: string;
    let service: ProvenanceService;
    const activity: ProvenanceActivity = {
      type: 'acquisition', description: 'Acquire a local fixture',
      agentId: 'research-fixture', inputs: [], outputs: ['REF-001'],
      metadata: { fixture: true },
    };

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      recordsDir = await fs.mkdtemp(join(tmpdir(), 'provenance-persistence-'));
      service = new ProvenanceService({ recordsDir });
    });

    afterEach(async () => {
      vi.useRealTimers();
      await fs.rm(recordsDir, { recursive: true, force: true });
    });

    it('persists the complete returned record before resolving', async () => {
      const record = await service.recordActivity(activity);
      expect(await fs.readdir(recordsDir)).toEqual([`${record.id}.json`]);
      expect(JSON.parse(await fs.readFile(join(recordsDir, `${record.id}.json`), 'utf8')))
        .toEqual(record);
      expect(record).toMatchObject({
        entity: { id: 'REF-001', type: 'artifact' },
        activity: { type: 'acquisition', attributes: { description: activity.description, fixture: true } },
        agent: { id: 'research-fixture' },
        relationships: {
          wasGeneratedBy: record.activity.id, wasDerivedFrom: [],
          wasAttributedTo: 'research-fixture', wasAssociatedWith: 'research-fixture',
        },
      });
      expect(Number.isFinite(Date.parse(record.timestamp))).toBe(true);
      expect(record.activity.startedAt).toBe(record.timestamp);
      expect(record.activity.endedAt).toBe(record.timestamp);
    });

    it('keeps records in memory without writing when persistence is disabled', async () => {
      service = new ProvenanceService({ recordsDir, autoPersist: false });
      await service.recordActivity(activity);
      expect(await fs.readdir(recordsDir)).toEqual([]);
      const chain = await service.queryLineage('REF-001');
      expect(chain.sources).toEqual(['REF-001']);
      expect(chain.activities).toHaveLength(1);
      expect(chain.activities[0].activity.outputs).toEqual(['REF-001']);
    });

    it('propagates a write failure instead of reporting a durable record', async () => {
      const blocked = join(recordsDir, 'regular-file');
      await fs.writeFile(blocked, 'block directory creation');
      service = new ProvenanceService({ recordsDir: blocked });
      await expect(service.recordActivity(activity)).rejects.toMatchObject({ code: 'ENOTDIR' });
    });

    it('exports every real record and its exact JSON relationships', async () => {
      const first = await service.recordActivity(activity);
      const second = await service.recordActivity({
        ...activity, type: 'transformation', inputs: ['REF-001'], outputs: ['summary-001'],
      });
      const json = await service.exportPROV('json');
      const doc = JSON.parse(json);
      expect(Object.keys(doc.entity).sort()).toEqual(['REF-001', 'summary-001']);
      expect(doc.activity[first.activity.id]).toMatchObject({
        'prov:startedAtTime': first.timestamp, 'prov:endedAtTime': first.timestamp,
      });
      expect(doc.agent).toHaveProperty('research-fixture');
      expect(doc.wasGeneratedBy['summary-001']).toEqual({
        'prov:entity': 'summary-001', 'prov:activity': second.activity.id,
      });
      expect(doc.wasDerivedFrom['summary-001-REF-001']).toEqual({
        'prov:generatedEntity': 'summary-001', 'prov:usedEntity': 'REF-001',
      });
      expect(doc.wasAttributedTo['summary-001']['prov:agent']).toBe('research-fixture');
      expect(doc.wasAssociatedWith[second.activity.id]['prov:agent']).toBe('research-fixture');
      expect(json).toContain('\n  ');
    });

    it('exports real entity, activity, agent and derivation triples as Turtle', async () => {
      const record = await service.recordActivity({ ...activity, inputs: ['source'] });
      const turtle = await service.exportPROV('turtle');
      expect(turtle).toContain('aiwg:REF-001 a prov:Entity');
      expect(turtle).toContain(`aiwg:${record.activity.id} a prov:Activity`);
      expect(turtle).toContain('aiwg:research-fixture a prov:Agent');
      expect(turtle).toContain('aiwg:REF-001 prov:wasDerivedFrom aiwg:source');
    });

    it('queries source and dependent activities without including unrelated records', async () => {
      await service.recordActivity(activity);
      await service.recordActivity({ ...activity, inputs: ['REF-001'], outputs: ['summary-001'] });
      await service.recordActivity({ ...activity, outputs: ['unrelated'] });
      const chain = await service.queryLineage('REF-001');
      expect(chain.entityId).toBe('REF-001');
      expect(chain.sources).toEqual(['REF-001']);
      expect(chain.derived).toEqual(['summary-001']);
      expect(chain.activities.map(item => item.activity.outputs)).toEqual([['REF-001'], ['summary-001']]);
      expect(await service.validateChain('REF-001')).toBe(true);
    });

    it('rejects a chain with an input that has no acquisition record', async () => {
      await service.recordActivity({ ...activity, inputs: ['missing-source'] });
      expect(await service.validateChain('REF-001')).toBe(false);
    });

    it('returns empty lineage for an unknown entity', async () => {
      expect(await service.queryLineage('missing')).toEqual({
        entityId: 'missing', activities: [], sources: [], derived: [],
      });
    });
  });
}
