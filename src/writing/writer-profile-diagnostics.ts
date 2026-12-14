// Publish only schema-owned fields and fixed writer-profile refinement reasons.
import type { WritingDiagnostic } from './writing-errors.js';

const refinements: Record<string, [string, string]> = {
  'Duplicate sample IDs': ['duplicate-sample-id', 'samples'],
  'Duplicate preference IDs': ['duplicate-preference-id', 'preferences'],
  'Invalid writer holdout partition': ['invalid-holdout-partition', 'holdoutGroups'],
  'Sample integrity mismatch': ['sample-sha256-mismatch', 'samples.sha256'],
  'Revoked sample must not retain text': ['revoked-sample-text', 'samples.text'],
  'Secret samples cannot permit sharing': ['secret-sample-sharing', 'samples.rights.shareText'],
  'Evidence must reference an approved usable sample span': ['unusable-sample-evidence', 'preferences.evidence/counterexamples'],
  'Evidence splits a Unicode code point': ['invalid-unicode-span', 'preferences.evidence/counterexamples'],
  'Unsupported expression value': ['unsupported-expression-value', 'preferences.value'],
  'Inferred preferences cannot claim author statements': ['inferred-author-statement', 'preferences.statement'],
  'Inferred preference requires evidence': ['inferred-evidence-required', 'preferences.evidence'],
  'Set override requires a supported value': ['unsupported-override-value', 'overrides.value'],
  'Only set overrides accept a value': ['unexpected-override-value', 'overrides.value'],
  'Legacy attachment integrity mismatch': ['legacy-integrity-mismatch', 'legacy'],
};
const fields = new Set('schemaVersion revision metadataSharingApproved id version name provenance source license samples text sha256 approved status rights useForVoice shareText sensitivity partition topic holdoutGroup holdoutGroups enrolledAt sampleId preferences key value origin confidence evidence start end statement task overrides action counterexamples legacy format kind raw payload cacheEpoch'.split(' '));

export function writerProfileDiagnostics(issues: Array<{ code: string; path: PropertyKey[]; message: string }>): WritingDiagnostic[] {
  return issues.map(issue => {
    const refinement = issue.code === 'custom' ? refinements[issue.message] : undefined;
    const field = issue.path.map(part => typeof part === 'number' ? String(part) : fields.has(String(part)) ? String(part) : '[field]').join('.');
    return { code: 'profile', reason: refinement?.[0] ?? `schema-${issue.code}`,
      field: `profile.${refinement?.[1] ?? (field || 'schema')}`, message: 'Invalid writer profile field; private sample text is omitted.' };
  });
}
