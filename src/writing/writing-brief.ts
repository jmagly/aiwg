import { createHash } from 'node:crypto';
import { z } from 'zod';
import { WritingValidationError, diagnosticId, writingFailure } from './writing-errors.js';
import { integer } from '../schema/zod-validation.mjs';

const id = z.string().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().min(1);
const span = { start: integer().nonnegative(), end: integer().nonnegative() };
const evidence = z.strictObject({ inputId: id, ...span });
const input = z.strictObject({
  id, kind: z.enum(['source', 'author-notes', 'existing-draft']), text,
  sha256: digest, provenance: z.strictObject({ source: text, version: text }),
  authorApproved: z.boolean(),
});
const proposition = z.strictObject({
  id, text, evidenceStrength: z.enum(['verified', 'reported', 'preliminary', 'experimental', 'unverified']),
  evidence: z.array(evidence).min(1), qualifiers: z.array(text),
});
const authorClaim = z.strictObject({
  id, kind: z.enum(['experience', 'opinion', 'intent', 'rationale']), text,
  evidence: z.array(evidence).min(1),
});
const correction = z.strictObject({
  id, ...span, expected: z.string(), replacement: z.string(), reason: text,
  authorAuthorized: z.literal(true),
});
export const writingBriefSchema = z.strictObject({
  schemaVersion: z.literal(1), id,
  operation: z.enum(['draft-from-notes', 'edit-existing', 'proofread-only', 'continue-author-text']),
  reader: z.strictObject({ task: z.string(), audience: text, requirements: z.array(text) }),
  intendedAction: z.string(), exclusions: z.array(text), inputs: z.array(input),
  propositions: z.array(proposition), limitations: z.array(proposition), authorClaims: z.array(authorClaim),
  sourceInputId: id.optional(),
  permissions: z.strictObject({ rephrase: z.boolean(), reorder: z.boolean(), addContent: z.boolean(), corrections: z.array(correction) }),
});
export type WritingBrief = z.infer<typeof writingBriefSchema>;
export type WritingBriefOperation = WritingBrief['operation'];
export interface BriefDiagnostic {
  code: 'schema' | 'integrity' | 'reference' | 'editorial-gap' | 'permission' | 'unsupported-claim' | 'protected-content';
  message: string;
  reason: string;
  field: string;
  /** Identifiers only: diagnostics never echo input/sample text. */
  referenceId?: string;
}
export interface BriefCheck { valid: boolean; diagnostics: BriefDiagnostic[] }
export const writingBriefHash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

function boundary(source: string, offset: number): boolean {
  return offset >= 0 && offset <= source.length
    && !(offset > 0 && offset < source.length && /[\uD800-\uDBFF]/.test(source[offset - 1]) && /[\uDC00-\uDFFF]/.test(source[offset]));
}
function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start === a.end ? a.start >= b.start && a.start <= b.end : a.start < b.end && a.end > b.start;
}

const briefKeys = new Set('schemaVersion id operation reader task audience requirements intendedAction exclusions inputs kind text sha256 provenance source version authorApproved propositions limitations authorClaims evidenceStrength evidence inputId start end qualifiers sourceInputId permissions rephrase reorder addContent corrections expected replacement reason authorAuthorized'.split(' '));
function briefField(parts: PropertyKey[]): string {
  return parts.map(part => typeof part === 'number' ? String(part) : briefKeys.has(String(part)) ? String(part) : '[field]').join('.') || 'brief';
}

/** Structural checks prove reference/permission integrity, not truth or semantic entailment. */
export function validateWritingBrief(value: unknown): BriefCheck {
  const parsed = writingBriefSchema.safeParse(value);
  if (!parsed.success) return { valid: false, diagnostics: parsed.error.issues.map(issue => ({
    code: 'schema', reason: `schema-${issue.code}`, field: briefField(issue.path),
    message: 'Invalid writing brief field; input text is omitted.',
  })) };
  const b = parsed.data;
  const diagnostics: BriefDiagnostic[] = [];
  const report = (code: BriefDiagnostic['code'], reason: string, field: string, message: string, referenceId?: string) => {
    const safeId = diagnosticId(referenceId);
    diagnostics.push({ code, reason, field, message, ...(safeId ? { referenceId: safeId } : {}) });
  };
  if (!b.reader.task.trim()) report('editorial-gap', 'reader-task-required', 'reader.task', 'Supply the reader task before drafting.');
  if (!b.intendedAction.trim()) report('editorial-gap', 'intended-action-required', 'intendedAction', 'Supply the intended reader action before drafting.');
  if (!b.propositions.length) report('editorial-gap', 'propositions-required', 'propositions', 'Supply supported propositions or look up context before drafting.');
  for (const [field, group] of [['inputs', b.inputs], ['propositions/limitations/authorClaims', [...b.propositions, ...b.limitations, ...b.authorClaims]], ['permissions.corrections', b.permissions.corrections]] as const) {
    const seen = new Set<string>();
    for (const item of group) {
      if (seen.has(item.id)) report('reference', 'duplicate-id', field, 'Duplicate identifiers are ambiguous.', item.id);
      seen.add(item.id);
    }
  }
  const inputs = new Map(b.inputs.map(v => [v.id, v]));
  for (const i of b.inputs) if (writingBriefHash(i.text) !== i.sha256) report('integrity', 'sha256-mismatch', 'inputs.sha256', 'sha256 mismatch.', i.id);
  for (const claim of [...b.propositions, ...b.limitations, ...b.authorClaims]) {
    for (const e of claim.evidence) {
      const source = inputs.get(e.inputId);
      if (!source) report('reference', 'evidence-input-not-found', 'evidence.inputId', 'Evidence input does not exist.', claim.id);
      else if (e.start >= e.end || !boundary(source.text, e.start) || !boundary(source.text, e.end)) report('reference', 'invalid-evidence-span', 'evidence', 'Evidence requires a nonempty Unicode-safe span.', claim.id);
      if ('kind' in claim && (!source || source.kind !== 'author-notes' || !source.authorApproved)) report('unsupported-claim', 'approved-author-notes-required', 'authorClaims.evidence', 'Personal experience, opinion, intent and rationale require approved author notes.', claim.id);
    }
    if ('kind' in claim && !claim.evidence.some(e => { const i = inputs.get(e.inputId); return i?.text.slice(e.start, e.end).includes(claim.text); })) report('unsupported-claim', 'author-claim-not-in-notes', 'authorClaims.text', 'Author claim wording must occur in the cited approved notes; paraphrases require review.', claim.id);
    if ('qualifiers' in claim && claim.qualifiers.some(q => !claim.text.includes(q))) report('protected-content', 'qualifier-not-in-text', 'qualifiers', 'qualifier not in text.', claim.id);
    if ('evidenceStrength' in claim && claim.evidenceStrength === 'experimental' && !claim.qualifiers.length) report('protected-content', 'experimental-qualifier-required', 'qualifiers', 'Experimental propositions require an explicit protected qualifier.', claim.id);
  }
  const source = b.sourceInputId ? inputs.get(b.sourceInputId) : undefined;
  if (b.sourceInputId && !source) report('reference', 'source-input-not-found', 'sourceInputId', 'Selected draft input does not exist.', b.sourceInputId);
  if (b.operation !== 'draft-from-notes' && (!source || source.kind !== 'existing-draft')) report('editorial-gap', 'existing-draft-required', 'sourceInputId', 'This operation requires an existing author draft.', b.sourceInputId);
  if (b.operation === 'proofread-only' && (b.permissions.rephrase || b.permissions.reorder || b.permissions.addContent)) report('permission', 'proofread-permissions', 'permissions', 'Proofread-only permits listed corrections, not rewriting, reordering or additions.');
  if (b.operation === 'continue-author-text' && (b.permissions.rephrase || b.permissions.reorder || !b.permissions.addContent)) report('permission', 'continuation-permissions', 'permissions', 'Continuation preserves the source prefix and permits only appended content.');
  for (const c of b.permissions.corrections) {
    if (!source || c.start > c.end || !boundary(source.text, c.start) || !boundary(source.text, c.end) || source.text.slice(c.start, c.end) !== c.expected) report('integrity', 'correction-source-mismatch', 'permissions.corrections', 'Authorized correction does not match its source span.', c.id);
  }
  return { valid: diagnostics.length === 0, diagnostics };
}

/** Parse only a complete, internally consistent brief; no guessed task, intent or sources. */
export function parseWritingBrief(value: unknown): WritingBrief {
  const check = validateWritingBrief(value);
  if (!check.valid) throw new WritingValidationError(check.diagnostics);
  return writingBriefSchema.parse(value);
}

export interface WritingBriefTarget { profileId: string; channel: 'article' | 'social' | 'email' | 'engineering' | 'conversation' }
export interface PreparedWritingBrief {
  brief: WritingBrief; target: WritingBriefTarget; briefDigest: string;
  lineage: { inputId: string; sha256: string; role: WritingBrief['inputs'][number]['kind'] }[];
  operation: WritingBriefOperation; permissions: WritingBrief['permissions'];
  factualVerification: 'not-performed';
}
/** Parameterization changes presentation targets only, never the brief or confidence. */
export function prepareWritingBrief(value: unknown, target: WritingBriefTarget): PreparedWritingBrief {
  const b = parseWritingBrief(value);
  const selection = z.strictObject({ profileId: id, channel: z.enum(['article', 'social', 'email', 'engineering', 'conversation']) }).safeParse(target);
  if (!selection.success) throw writingFailure('invalid-target', 'target', 'Invalid writing brief target.');
  return { brief: structuredClone(b), target: selection.data, briefDigest: writingBriefHash(JSON.stringify(b)),
    lineage: b.inputs.map(i => ({ inputId: i.id, sha256: i.sha256, role: i.kind })),
    operation: b.operation, permissions: structuredClone(b.permissions), factualVerification: 'not-performed' };
}

export interface ProposedBriefClaim { kind: 'proposition' | 'experience' | 'opinion' | 'intent' | 'rationale'; text: string; groundedIn: string[] }
/** Exact supported wording only. Paraphrases need review; matching IDs alone cannot approve invented text. */
export function validateBriefClaims(value: unknown, proposed: ProposedBriefClaim[]): BriefCheck {
  const check = validateWritingBrief(value);
  if (!check.valid) return check;
  const b = parseWritingBrief(value);
  const proposal = z.array(z.strictObject({ kind: z.enum(['proposition', 'experience', 'opinion', 'intent', 'rationale']), text, groundedIn: z.array(id) })).safeParse(proposed);
  if (!proposal.success) return { valid: false, diagnostics: [{ code: 'schema', reason: 'invalid-proposed-claim', field: 'proposed', message: 'Invalid proposed claim shape; input text is omitted.' }] };
  const claims = [...b.propositions.map(p => ({ ...p, kind: 'proposition' as const })), ...b.limitations.map(p => ({ ...p, kind: 'proposition' as const })), ...b.authorClaims];
  const diagnostics: BriefDiagnostic[] = [];
  for (const p of proposal.data) {
    const matches = claims.filter(c => p.groundedIn.includes(c.id));
    if (!p.groundedIn.length || matches.length !== new Set(p.groundedIn).size || !matches.some(c => c.kind === p.kind && c.text === p.text)) diagnostics.push({ code: 'unsupported-claim', reason: 'claim-not-grounded', field: 'proposed', message: 'Proposed claim needs supplied matching wording and grounded input lineage; paraphrase or new content requires author review.' });
  }
  return { valid: diagnostics.length === 0, diagnostics };
}

export interface BriefEditResult extends BriefCheck {
  text: string;
  lineage: { sourceInputId?: string; sourceDigest?: string; finalDigest: string; correctionIds: string[]; briefDigest?: string };
}
/** Apply only explicitly authorized, exact corrections; on any failure return the unchanged source. */
export function applyProofreadCorrections(value: unknown, correctionIds: string[]): BriefEditResult {
  const structural = writingBriefSchema.safeParse(value);
  const source = structural.success ? structural.data.inputs.find(i => i.id === structural.data.sourceInputId) : undefined;
  const original = source?.text ?? '';
  const result = (check: BriefCheck, output = original, applied: string[] = []): BriefEditResult => ({ ...check, text: output,
    lineage: { sourceInputId: source?.id, sourceDigest: source?.sha256, finalDigest: writingBriefHash(output), correctionIds: applied,
      ...(structural.success ? { briefDigest: writingBriefHash(JSON.stringify(structural.data)) } : {}) } });
  const check = validateWritingBrief(value);
  if (!check.valid) return result(check);
  const b = parseWritingBrief(value);
  if (b.operation !== 'proofread-only') return result({ valid: false, diagnostics: [{ code: 'permission', reason: 'proofread-operation-required', field: 'operation', message: 'Correction application requires proofread-only operation.' }] });
  if (!z.array(id).safeParse(correctionIds).success) return result({ valid: false, diagnostics: [{ code: 'permission', reason: 'invalid-correction-id', field: 'correctionIds', message: 'Correction selection must contain authorized identifiers.' }] });
  const corrections = correctionIds.map(key => b.permissions.corrections.find(c => c.id === key));
  const selectionDiagnostics: BriefDiagnostic[] = [];
  const seen = new Set<string>();
  correctionIds.forEach((key, index) => {
    if (seen.has(key) || !corrections[index]) selectionDiagnostics.push({ code: 'permission',
      reason: seen.has(key) ? 'duplicate-correction-id' : 'unknown-correction-id', field: 'correctionIds',
      message: 'Only unique, explicitly authorized correction IDs may be applied.',
      ...(diagnosticId(key) ? { referenceId: key } : {}),
    });
    seen.add(key);
  });
  if (selectionDiagnostics.length) return result({ valid: false, diagnostics: selectionDiagnostics });
  const selected = corrections.filter((c): c is NonNullable<typeof c> => !!c).sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < selected.length; i++) if (overlaps(selected[i], selected[i - 1]) || selected[i].start === selected[i - 1].start) return result({ valid: false, diagnostics: [{ code: 'permission', reason: 'overlapping-corrections', field: 'permissions.corrections', referenceId: diagnosticId(selected[i].id), message: 'Overlapping corrections require author review.' }] });
  // Protect cited source spans, including experimental qualifiers and limitations.
  const protectedSpans = [...b.propositions, ...b.limitations, ...b.authorClaims].flatMap(c => c.evidence).filter(e => e.inputId === source!.id);
  const qualifiers = [...b.propositions, ...b.limitations].flatMap(c => c.qualifiers);
  for (const q of qualifiers) {
    for (let at = original.indexOf(q); at >= 0; at = original.indexOf(q, at + q.length)) protectedSpans.push({ inputId: source!.id, start: at, end: at + q.length });
  }
  const protectedCorrections = selected.filter(c => c.expected !== c.replacement && protectedSpans.some(s => overlaps(c, s)));
  if (protectedCorrections.length) return result({ valid: false, diagnostics: protectedCorrections.map(c => ({
    code: 'protected-content', reason: 'correction-changes-protected-content', field: 'permissions.corrections', referenceId: diagnosticId(c.id),
    message: 'A correction changes grounded content or a protected qualification; author review is required.',
  })) });
  let output = original;
  for (const c of [...selected].reverse()) output = output.slice(0, c.start) + c.replacement + output.slice(c.end);
  return result({ valid: true, diagnostics: [] }, output, selected.map(c => c.id));
}
