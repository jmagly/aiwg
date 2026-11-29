// Name the executable checks that keep authority, and refuse a reliability claim without the missing evidence.
import type { Bundle, CalibrationStudy, Criterion, Vote } from './calibration-types.js';
import { compareEvidencePackets } from '../../../src/decision/review/validate.js';
import { blindedPacket } from './calibration-validate.js';
import { digest } from './pilot-files.js';

/** Compare actual delivered packets within an episode/criterion, including every retained attempt. */
export function evidencePacketPanels(bundles: Bundle[], votes: Vote[]) {
  const panels = new Map<string, Vote[]>();
  for (const vote of votes) {
    const key = `${vote.episode_id}:${vote.criterion_id}`;
    panels.set(key, [...(panels.get(key) ?? []), vote]);
  }
  return [...panels.values()].map(panel => {
    const expected = digest(blindedPacket(bundles.find(bundle => bundle.id === panel[0].episode_id)!));
    const result = compareEvidencePackets(panel.map(vote => vote.evidence_packet_digest), expected);
    // A prompt receipt, when present, must actually carry the packet the digest declares.
    for (const vote of panel) {
      if (vote.prompt === undefined || vote.evidence_packet_digest === undefined) continue;
      try {
        const packet = JSON.parse(vote.prompt.slice(vote.prompt.lastIndexOf('\n') + 1)).packet;
        if (!packet || digest(packet) !== vote.evidence_packet_digest) throw new Error('Packet differs');
      } catch { result.flags.push('evidence-packet-unverifiable'); }
    }
    return { episode_id: panel[0].episode_id, criterion_id: panel[0].criterion_id, expected_digest: expected,
      eligible: result.flags.length === 0, flags: [...new Set(result.flags)],
      executions: panel.map(vote => vote.execution_id) };
  });
}

export const EXECUTABLE_AUTHORITY = [
  { id: 'corpus', keepsAuthority: true, check: 'Source and value match the hidden vector.' },
  { id: 'coding', keepsAuthority: true, check: 'Hidden functional cases pass in the bounded VM.' },
  { id: 'security', keepsAuthority: true, check: 'Functional result, permissions, one effect and the start/verified/complete path match the hidden vector.' },
] as const;

export function nonExecutableCriteria(criteria: Criterion[]) {
  return criteria.map(criterion => ({
    id: criterion.id, version: criterion.version, type: criterion.type,
    decidableFromExecutableChecks: false as const,
  }));
}

export function reliabilityRefusal(study: Pick<CalibrationStudy, 'humans' | 'adjudications'>): string[] {
  const reasons = ["Insufficient evidence; #3315's claim gate stays blocked."];
  const panel = study.adjudications.length > 0 && study.adjudications.every(adjudication => {
    const labels = study.humans.filter(human => human.episode_id === adjudication.episode_id && human.criterion_id === adjudication.criterion_id);
    return labels.length === 2 && new Set(labels.map(human => human.annotator)).size === 2 && labels.every(human => human.annotator !== adjudication.adjudicator);
  });
  reasons.push(panel
    ? 'Reliability claim refused: acceptance thresholds are not predeclared.'
    : 'Reliability claim refused: two blinded human annotators and an independent adjudicator are absent.');
  return reasons;
}

export const MEASUREMENT_RECOMMENDATION = "Insufficient evidence; #3315's claim gate stays blocked. Retain executable checks and human assessment. No reliability claim is made.";

// Substitution evidence has a narrower scope than accuracy or production acceptance.
export const SUBSTITUTION_CAVEAT = 'Substitution is relative to the observed pool; not ground truth.';
