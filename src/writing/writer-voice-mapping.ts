import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parseWriterProfile, resolveWriterPreferences, type WriterProfile, type WriterPreferenceKey } from './writer-profile.js';

/** Versioned editorial conventions, not measured distances or evidence confidence. */
export const WRITER_VOICE_MAPPING_VERSION = '1.0.0' as const;
export const MAPPED_WRITER_KEYS = ['lexicalChoice', 'directness', 'sentenceLength', 'rhetoric', 'warmth'] as const;
type MappedKey = typeof MAPPED_WRITER_KEYS[number];
type Settings = Partial<Record<MappedKey, string>>;
export const UNMAPPED_WRITER_FIELDS = [
  'schemaVersion', 'revision', 'cacheEpoch', 'name', 'provenance', 'metadataSharingApproved',
  'samples', 'holdoutGroups', 'preferences.id', 'preferences.origin', 'preferences.confidence',
  'preferences.evidence', 'preferences.statement', 'preferences.status', 'preferences.task',
  'overrides', 'counterexamples', 'legacy', 'dialect', 'register', 'formality',
  'paragraphLength', 'contractions', 'punctuation', 'structure',
] as const;

const tone = z.number().min(0).max(1);
export const mappedWriterVoiceSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/).max(64), version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.literal('Author-controlled advisory expression profile.'),
  tone: z.strictObject({ formality: tone, confidence: tone, warmth: tone, energy: tone, complexity: tone }),
  vocabulary: z.strictObject({ prefer: z.array(z.string()), avoid: z.array(z.string()) }),
  structure: z.strictObject({ sentence_length: z.enum(['short', 'varied', 'long']).optional(), use_analogies: z.enum(['rarely', 'when-appropriate', 'frequently']).optional() }),
  metadata: z.strictObject({ writerMappingVersion: z.literal(WRITER_VOICE_MAPPING_VERSION), writerMappedKeys: z.array(z.enum(MAPPED_WRITER_KEYS)) }),
});
export type MappedWriterVoice = z.infer<typeof mappedWriterVoiceSchema>;
const lexical = {
  familiar: { complexity: 0.25, prefer: ['familiar words'], avoid: ['unnecessary jargon'] },
  contextual: { complexity: 0.5, prefer: [], avoid: [] },
  technical: { complexity: 0.75, prefer: ['precise technical terms'], avoid: ['unnecessary jargon'] },
} as const;
const directness = { gentle: 0.25, neutral: 0.5, direct: 0.75 } as const;
const warmth = { reserved: 0.25, neutral: 0.5, warm: 0.75 } as const;
const rhetoric = { plain: 'rarely', contextual: 'when-appropriate', illustrative: 'frequently' } as const;

function project(name: string, version: string, settings: Settings): MappedWriterVoice {
  const words = lexical[settings.lexicalChoice as keyof typeof lexical] ?? lexical.contextual;
  return mappedWriterVoiceSchema.parse({
    name, version, description: 'Author-controlled advisory expression profile.',
    tone: { formality: 0.5, confidence: directness[settings.directness as keyof typeof directness] ?? 0.5,
      warmth: warmth[settings.warmth as keyof typeof warmth] ?? 0.5, energy: 0.5, complexity: words.complexity },
    vocabulary: { prefer: [...words.prefer], avoid: [...words.avoid] },
    structure: {
      ...(settings.sentenceLength ? { sentence_length: settings.sentenceLength } : {}),
      ...(settings.rhetoric ? { use_analogies: rhetoric[settings.rhetoric as keyof typeof rhetoric] } : {}),
    },
    metadata: { writerMappingVersion: WRITER_VOICE_MAPPING_VERSION, writerMappedKeys: MAPPED_WRITER_KEYS.filter(k => settings[k] !== undefined) },
  });
}

/** Exports expression guidance only. Private evidence and reserved samples never enter voice-apply. */
export function mapWriterProfileToVoice(input: WriterProfile, options: { task?: string } = {}) {
  const writer = parseWriterProfile(input);
  const resolved = resolveWriterPreferences(writer, options);
  const settings: Settings = {};
  for (const key of MAPPED_WRITER_KEYS) if (resolved.settings[key] !== undefined) settings[key] = resolved.settings[key];
  // Preserve ordinary IDs; bound and disambiguate names the legacy schema cannot represent.
  const rawName = `writer-${writer.id}`;
  const name = rawName.length <= 64 && /^[a-z][a-z0-9-]*$/.test(rawName) ? rawName
    : `${rawName.replace(/[^a-z0-9-]/g, '-').slice(0, 51)}-${createHash('sha256').update(writer.id).digest('hex').slice(0, 12)}`;
  const profile = project(name, writer.version, settings);
  const diagnostics = [...resolved.diagnostics];
  const omitted = Object.keys(resolved.settings).filter(k => !MAPPED_WRITER_KEYS.includes(k as MappedKey));
  if (omitted.length) diagnostics.push(`Unmapped expression controls: ${omitted.join(', ')}.`);
  const fallback = Object.keys(settings).length === 0;
  if (fallback && !resolved.fallback) diagnostics.push('No mapped expression controls; neutral numeric fallback.');
  return { profile, mappingVersion: WRITER_VOICE_MAPPING_VERSION, fallback, diagnostics, unmappedFields: [...UNMAPPED_WRITER_FIELDS] };
}

/** Recover only the canonical expression projection; never fabricate an evidence-linked writer profile. */
export function recoverMappedWriterSettings(input: unknown): Partial<Record<WriterPreferenceKey, string>> {
  const voice = mappedWriterVoiceSchema.parse(input);
  const settings: Settings = {};
  const inverse = (map: Record<string, string | number>, value: string | number) => Object.keys(map).find(k => map[k] === value);
  for (const key of voice.metadata.writerMappedKeys) {
    if (key === 'lexicalChoice') settings[key] = Object.keys(lexical).find(k => lexical[k as keyof typeof lexical].complexity === voice.tone.complexity);
    if (key === 'directness') settings[key] = inverse(directness, voice.tone.confidence);
    if (key === 'warmth') settings[key] = inverse(warmth, voice.tone.warmth);
    if (key === 'sentenceLength') settings[key] = voice.structure.sentence_length;
    if (key === 'rhetoric') settings[key] = inverse(rhetoric, voice.structure.use_analogies ?? '');
    if (settings[key] === undefined) throw new Error('Voice does not match the versioned writer mapping');
  }
  if (!isDeepStrictEqual(voice, project(voice.name, voice.version, settings))) throw new Error('Voice does not match the versioned writer mapping');
  return settings;
}
