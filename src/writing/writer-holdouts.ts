import { z } from 'zod';
import { dateTime } from '../schema/zod-validation.mjs';
import type { WriterProfile, WriterSample } from './writer-profile.js';

const identifier = z.string().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
export const writerTopicSchema = z.string().min(1).max(200).refine(s => s.trim().length > 0);
export const writerHoldoutGroupSchema = z.strictObject({
  id: identifier, topic: writerTopicSchema, enrolledAt: dateTime(),
  samples: z.array(z.strictObject({ sampleId: identifier, sha256: z.string().regex(/^[a-f0-9]{64}$/) })).min(1),
});
const topicKey = (topic: string) => topic.normalize('NFKC').trim().toLowerCase();
type ReservedDocument = { id: string; sha256: string; topic?: string };

/** Topic and content reservations survive removal/revocation of retained sample bodies. */
export function isWriterHoldout(profile: Pick<WriterProfile, 'holdoutGroups'>, document: ReservedDocument): boolean {
  return (profile.holdoutGroups ?? []).some(g =>
    (document.topic !== undefined && topicKey(g.topic) === topicKey(document.topic)) ||
    g.samples.some(s => s.sampleId === document.id || s.sha256 === document.sha256));
}

/** Cross references supplement the persisted JSON schema; no sample text is echoed. */
export function validateWriterHoldouts(profile: Pick<WriterProfile, 'holdoutGroups' | 'samples'>): void {
  const groups = profile.holdoutGroups ?? [];
  if (new Set(groups.map(g => g.id)).size !== groups.length || new Set(groups.map(g => topicKey(g.topic))).size !== groups.length) throw new Error('Duplicate writer holdout group or topic');
  const ids = new Set<string>(); const hashes = new Set<string>();
  for (const group of groups) for (const s of group.samples) {
    if (ids.has(s.sampleId) || hashes.has(s.sha256)) throw new Error('Duplicate writer holdout enrollment');
    ids.add(s.sampleId); hashes.add(s.sha256);
  }
  for (const s of profile.samples) {
    if (s.partition === 'holdout') {
      const group = groups.find(g => g.id === s.holdoutGroup);
      if (!group || !s.topic || topicKey(group.topic) !== topicKey(s.topic) || !group.samples.some(e => e.sampleId === s.id && e.sha256 === s.sha256)) throw new Error('Invalid writer holdout enrollment');
    } else if (s.holdoutGroup !== undefined || isWriterHoldout(profile, s)) throw new Error('Writer holdout cannot enter development');
  }
}

/** Run while the existing store lock is held, before an update is published. */
export function assertWriterHoldoutTransition(current: WriterProfile | undefined, next: WriterProfile): void {
  // A new store can restore reservations after retained sample records were removed.
  if (!current) return;
  for (const group of current.holdoutGroups ?? []) {
    const replacement = next.holdoutGroups?.find(g => g.id === group.id);
    if (JSON.stringify(group) !== JSON.stringify(replacement)) throw new Error('Writer holdout enrollment is immutable');
  }
  const priorDevelopment = current.samples.filter(s => s.partition !== 'holdout');
  for (const group of next.holdoutGroups ?? []) {
    if (current.holdoutGroups?.some(g => g.id === group.id)) continue;
    if (priorDevelopment.some(s => isWriterHoldout({ holdoutGroups: [group] }, s))) throw new Error('Writer holdout requires a fresh topic and fresh samples');
    // New groups added to an existing store require samples at enrollment.
    if (group.samples.some(e => !next.samples.some(s => s.id === e.sampleId && s.sha256 === e.sha256 && s.partition === 'holdout'))) throw new Error('Writer holdout enrollment requires samples');
  }
}

/** Development, selector fitting and ordinary evaluation may use only unreserved data. */
export function assertWriterDocumentsAllowed(profile: WriterProfile, documents: ReservedDocument[]): void {
  if (documents.some(d => isWriterHoldout(profile, d))) throw new Error('Reserved writer holdout cannot enter development, selector fitting or evaluation');
}

export function isDevelopmentWriterSample(profile: WriterProfile, sample: WriterSample): boolean {
  return sample.partition !== 'holdout' && !isWriterHoldout(profile, sample);
}
