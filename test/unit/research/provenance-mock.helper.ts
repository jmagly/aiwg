import type { ProvenanceRecord, ProvenanceActivity, ProvenanceChain } from '@/research/services/types.js';

// Mock Provenance Service (implementation pending)
export class MockProvenanceService {
  private records = new Map<string, ProvenanceRecord>();
  private derivations = new Map<string, Array<{ source: string; type: string }>>();

  generatePROVRecord(
    entityId: string,
    activityType: 'acquisition' | 'transformation' | 'analysis' | 'validation',
    agentId: string
  ): ProvenanceRecord {
    const timestamp = new Date().toISOString();

    const record: ProvenanceRecord = {
      id: `prov-${Date.now()}`,
      timestamp,
      entity: {
        id: `urn:aiwg:entity:${entityId}`,
        type: 'ResearchPaper',
        attributes: {},
      },
      activity: {
        id: `urn:aiwg:activity:${activityType}:${Date.now()}`,
        type: activityType,
        startedAt: timestamp,
        endedAt: timestamp,
        attributes: {},
      },
      agent: {
        id: `urn:aiwg:agent:${agentId}`,
        type: 'software',
        attributes: { version: '1.0.0' },
      },
      relationships: {
        wasGeneratedBy: `urn:aiwg:activity:${activityType}:${Date.now()}`,
        wasAttributedTo: `urn:aiwg:agent:${agentId}`,
      },
    };

    this.records.set(record.id, record);
    return record;
  }

  trackDerivation(derivedEntityId: string, sources: Array<{ source: string; type: string }>): void {
    this.derivations.set(derivedEntityId, sources);
  }

  async queryLineage(entityId: string): Promise<ProvenanceChain> {
    const sources = this.derivations.get(entityId) || [];

    const activities: Array<{
      activity: ProvenanceActivity;
      timestamp: string;
      agent: string;
    }> = [];

    // Build chain from derivations
    sources.forEach((source) => {
      activities.push({
        activity: {
          type: 'transformation',
          description: `Derived from ${source.source} via ${source.type}`,
          agentId: 'research-service',
          inputs: [source.source],
          outputs: [entityId],
        },
        timestamp: new Date().toISOString(),
        agent: 'research-service',
      });
    });

    return {
      entityId,
      activities,
      sources: sources.map((s) => s.source),
      derived: [],
    };
  }

  validateChain(chain: ProvenanceChain): boolean {
    // Check that all sources exist and chain is complete
    if (chain.activities.length === 0 && chain.sources.length === 0) {
      return true; // Leaf entity
    }

    // Verify activities reference correct entities
    for (const activity of chain.activities) {
      if (!activity.activity.inputs.includes(chain.entityId) &&
          !activity.activity.outputs.includes(chain.entityId)) {
        return false;
      }
    }

    return true;
  }

  exportPROVJSON(record: ProvenanceRecord): string {
    return JSON.stringify(
      {
        entity: {
          [record.entity.id]: {
            'prov:type': record.entity.type,
            ...record.entity.attributes,
          },
        },
        activity: {
          [record.activity.id]: {
            'prov:type': record.activity.type,
            'prov:startTime': record.activity.startedAt,
            'prov:endTime': record.activity.endedAt,
            ...record.activity.attributes,
          },
        },
        agent: {
          [record.agent.id]: {
            'prov:type': record.agent.type,
            ...record.agent.attributes,
          },
        },
        wasGeneratedBy: record.relationships.wasGeneratedBy
          ? {
              [record.entity.id]: record.relationships.wasGeneratedBy,
            }
          : undefined,
        wasAttributedTo: record.relationships.wasAttributedTo
          ? {
              [record.entity.id]: record.relationships.wasAttributedTo,
            }
          : undefined,
        wasDerivedFrom: record.relationships.wasDerivedFrom
          ? {
              [record.entity.id]: record.relationships.wasDerivedFrom,
            }
          : undefined,
      },
      null,
      2
    );
  }
}
