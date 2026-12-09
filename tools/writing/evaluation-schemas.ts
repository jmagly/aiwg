// Regenerate after changing the versioned evaluation record shapes: ./node_modules/.bin/tsx tools/writing/evaluation-schemas.ts
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { evaluationManifestSchema, preregistrationSchema, stimulusSchema } from '../../src/writing/voice-evaluation.js';
import { evaluationStudySchema, evaluationBlindSchema, evaluationCalibrationSchema } from '../../src/writing/voice-evaluation-records.js';
import { evaluationReportSchema, evaluationCalibrationResultSchema } from '../../src/writing/voice-evaluation-report-schema.js';
import { evaluationSnapshotSchema, evaluationCurrentSchema, evaluationFreshnessSchema } from '../../src/writing/voice-evaluation-freshness.js';
const schemas = { snapshot: evaluationSnapshotSchema, current: evaluationCurrentSchema, freshness: evaluationFreshnessSchema, report: evaluationReportSchema, result: evaluationCalibrationResultSchema, manifest: evaluationManifestSchema, preregistration: preregistrationSchema, stimulus: stimulusSchema, study: evaluationStudySchema, blind: evaluationBlindSchema, calibration: evaluationCalibrationSchema };
const uri = (name: string) => `https://aiwg.io/schemas/writing/voice-evaluation-${name}.v1.schema.json`;
for (const [name, schema] of Object.entries(schemas)) {
  const value = z.toJSONSchema(schema) as Record<string, any>;
  value.$id = uri(name);
  if (name === 'study') for (const field of ['manifest', 'preregistration']) value.properties[field] = { $ref: uri(field) };
  if (name === 'snapshot') value.properties.stimulusIds.uniqueItems = true;
  if (name === 'study') value.properties.snapshots.items = { $ref: uri('snapshot') };
  if (name === 'report') value.properties.reevaluation = { $ref: uri('freshness') };
  if (name === 'study') value.properties.stimuli.items = { $ref: uri('stimulus') };
  if (name === 'blind') value.properties.privateKeyMap.items.properties.items.items.properties.stimulus = { $ref: uri('stimulus') };
  if (name === 'report') value.properties.calibration = { anyOf: [{ $ref: uri('result') }, { type: 'null' }] };
  if (name === 'calibration') value.properties.blind = { $ref: uri('blind') };
  const strictUnions = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.type) && node.type.filter((type: string) => type !== 'null').length > 1) {
      node.anyOf = node.type.map((type: string) => ({ type })); delete node.type;
    }
    Object.values(node).forEach(strictUnions);
  };
  strictUnions(value);
  // Compact leaves keep large object contracts reviewable and below the repository's file-size limit.
  const format = (v: any, depth = 0): string => {
    const compact = JSON.stringify(v);
    if (compact.length <= 110 || !v || typeof v !== 'object') return compact;
    const indent = '  '.repeat(depth + 1);
    const entries = Array.isArray(v) ? v.map(item => format(item, depth + 1)) : Object.entries(v).map(([key, item]) => `${JSON.stringify(key)}: ${format(item, depth + 1)}`);
    return `${Array.isArray(v) ? '[' : '{'}\n${indent}${entries.join(`,\n${indent}`)}\n${'  '.repeat(depth)}${Array.isArray(v) ? ']' : '}'}`;
  };
  writeFileSync(`schemas/writing/voice-evaluation-${name}.v1.schema.json`, format(value) + '\n');
}
