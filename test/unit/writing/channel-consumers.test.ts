import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyWritingChannel, type WritingChannel } from '../../../src/writing/writing-channels.js';
import { parseWritingBrief, writingBriefHash } from '../../../src/writing/writing-brief.js';
import { parseWriterProfile } from '../../../src/writing/writer-profile.js';
import { WriterProfileStore } from '../../../src/writing/writer-profile-store.js';
import pilots from '../../fixtures/writing/channel-pilots.v1.json';

const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const fixture = (name: string) => readFile(`test/fixtures/writing/channels/${name}.md`, 'utf8').then(s => s.trim());
const channels: WritingChannel[] = ['article', 'social', 'email', 'engineering', 'conversation'];
const action = 'Run `preview --dry-run`.';
const limitation = 'Support is experimental; authenticated execution remains unqualified.';
const cta = 'Share the workflow to test.';
const technical = 'The adapter exposes an HTTP API. Guidance for ISO/IEC 25010 is advisory.';
function brief(text: string) {
  return parseWritingBrief({ schemaVersion: 1, id: 'channel-shared', operation: 'draft-from-notes',
    reader: { task: 'Assess the adapter preview', audience: 'operators', requirements: [] }, intendedAction: action,
    exclusions: ['Unqualified production claims'], inputs: [{ id: 'facts', kind: 'source', text, sha256: writingBriefHash(text), provenance: { source: 'synthetic fixture', version: '1' }, authorApproved: false }],
    propositions: [{ id: 'api', text: technical, evidenceStrength: 'reported', qualifiers: ['advisory'], evidence: [{ inputId: 'facts', start: text.indexOf(technical), end: text.indexOf(technical) + technical.length }] }],
    limitations: [{ id: 'support', text: limitation, evidenceStrength: 'experimental', qualifiers: ['experimental', 'unqualified'], evidence: [{ inputId: 'facts', start: text.indexOf(limitation), end: text.indexOf(limitation) + limitation.length }] }],
    authorClaims: [], permissions: { rephrase: true, reorder: true, addContent: false, corrections: [] } });
}
async function setup() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'voice-consumer-')); roots.push(cwd);
  vi.stubEnv('HOME', cwd); vi.stubEnv('AIWG_CONFIG', path.join(cwd, 'config')); vi.stubEnv('AIWG_SESSION_ID', path.basename(cwd));
  for (const [id, punctuation] of [['measured', 'contextual'], ['direct', 'varied']] as const) {
    await new WriterProfileStore({ cwd }).save(parseWriterProfile({ schemaVersion: 1, id, name: id, version: '1.0.0', provenance: { source: 'synthetic explicit preferences', license: 'MIT' }, samples: [], preferences: [
      { id: 'punctuation', key: 'punctuation', value: punctuation, origin: 'explicit', confidence: 'high' },
    ] }), 0);
  }
  return { cwd, frameworkRoot: cwd, provider: 'fixture-only', consumer: 'channel-fixture', format: 'prose' as const };
}
/** Fixture renderer exercises the callback boundary, not a generation model or quality judge. */
function render(text: string, mode: { id: string; instructions: string }, channel: WritingChannel): string {
  if (mode.id.startsWith('writer-')) {
    const varied = mode.instructions.includes('"punctuation":"varied"');
    const [base, aside] = {
      article: ['The preview details follow', 'including scope'],
      social: ['This announcement includes the preview details', 'and limits'],
      email: ['The preview details are ready for review', 'with limits'],
      engineering: ['The adapter description includes its scope', 'and technical terms'],
      conversation: ['The preview details include its limits', 'and the next action'],
    }[channel];
    const lead = varied ? `${base}—${aside}.` : `${base} (${aside}).`;
    const parts = text.replace(/^(?:# Preview|Subject: Preview|## Preview)\n\n/u, '').split(/\n+/u);
    return [lead, ...parts.slice(1)].join('\n\n');
  }
  const parts = text.replace(/^(?:# Preview|Subject: Preview|## Preview)\n\n/u, '').split(/\n+/u);
  const prefix = { article: '# Preview\n\n', social: '', email: 'Subject: Preview\n\n', engineering: '## Preview\n\n', conversation: '' }[channel];
  return prefix + parts.join(['article', 'email', 'engineering'].includes(channel) ? '\n\n' : '\n');
}
const constraints = { requiredLiterals: [technical, '[Preview](https://example.test/a_(b))'], limitationPlacements: [{ action, limitation }], cta };
describe('channel consumers using one fact brief and two explicit authors', () => {
  it('renders ten complete fixtures with shared facts, distinct punctuation and independent channel structure', async () => {
    const request = await setup(); const source = await fixture('brief'); const shared = brief(source); const digests = new Set();
    for (const author of ['measured', 'direct']) {
      const store = new WriterProfileStore({ cwd: request.cwd }); const before = await store.read(author); const leads: string[] = [];
      for (const channel of channels) {
        const result = await applyWritingChannel(source, { ...request, channel, brief: shared, invocationModes: [`writer-${author}`], constraints,
          transform: (text, mode, context) => { expect(context.brief).toEqual(shared); return render(text, mode, channel); }, runtime: { validateFinal: () => ({ outcome: 'pass' }) } });
        expect(result.content).toBe(await fixture(`${author}-${channel}`));
        leads.push(result.content.replace(/^(?:# Preview|Subject: Preview|## Preview)\n\n/u, '').split('\n')[0]);
        expect(result.state.applied).toEqual([`writer-${author}`, `channel-${channel}`]);
        expect(result.state.fallback).toBe('none'); expect(result.channelCheck.valid).toBe(true);
        expect(result.receipt.qualityEvaluation).toBe('not-performed'); digests.add(result.receipt.briefDigest);
        expect(result.content).toContain(technical); expect(result.content).toContain(limitation);
      }
      expect(new Set(leads).size).toBe(5);
      expect(await store.read(author)).toEqual(before);
    }
    expect(digests.size).toBe(1);
  });
  it('transforms article→social→email with the same author and unchanged fact lineage', async () => {
    const request = await setup(); const source = await fixture('brief'); const shared = brief(source); let text = source;
    for (const channel of ['article', 'social', 'email'] as WritingChannel[]) {
      const result = await applyWritingChannel(text, { ...request, channel, brief: shared, invocationModes: ['writer-measured'], constraints,
        transform: (text, mode) => render(text, mode, channel), runtime: { validateFinal: () => ({ outcome: 'pass' }) } });
      text = result.content; expect(text).toBe(await fixture(`measured-${channel}`)); expect(result.state.fallback).toBe('none');
    }
  });
  it('keeps one complete announcement for each chat destination and refuses a budget that would lose the caveat', async () => {
    const request = await setup(); const source = await fixture('brief');
    for (const destination of ['telegram', 'discord'] as const) {
      const output = await fixture('direct-social');
      const result = await applyWritingChannel(source, { ...request, channel: 'social', brief: brief(source), invocationModes: ['writer-direct'],
        constraints: { ...constraints, destination, maxCharacters: [...output].length }, transform: (t, m) => render(t, m, 'social'), runtime: { validateFinal: () => ({ outcome: 'pass' }) } });
      expect(result.posts).toEqual([output]); expect(output.split(cta)).toHaveLength(2);
      const rejected = await applyWritingChannel(source, { ...request, channel: 'social', brief: brief(source), constraints: { ...constraints, destination, maxCharacters: 20 } });
      expect(rejected.content).toBe(source); expect(rejected.posts).toEqual([]); expect(rejected.channelCheck.issues).toContain('character-limit');
    }
  });
  it('protects explicit caveats during callbacks and rejects relocation after a favorable fixture reviewer', async () => {
    const request = await setup(); const source = await fixture('brief');
    const result = await applyWritingChannel(source, { ...request, invocationModes: [], channel: 'engineering', brief: brief(source), constraints,
      transform: text => { expect(text).not.toContain(limitation); return text.replace(/(\uE000AIWG_OUTPUT_MODE_+\d+\uE001) (\uE000AIWG_OUTPUT_MODE_+\d+\uE001)/u, '$1\n\n$2'); },
      runtime: { validateFinal: () => ({ outcome: 'pass' }) } });
    expect(result.content).toBe(source); expect(result.state.fallback).toBe('unaltered'); expect(result.state.applied).toEqual([]);
  });
  it('validates OMP/Antigravity caveats once beside the preview action and rejects repeated or detached support text', async () => {
    const request = await setup();
    for (const pilot of pilots.pilots) {
      const action = pilot.id === 'omp' ? '`aiwg use sdlc --provider omp --dry-run`' : '`aiwg use sdlc --provider antigravity --dry-run`';
      const limitation = pilot.id === 'omp' ? 'Local Linux checks do not qualify every runtime configuration.' : 'authenticated model execution has not been qualified.';
      const caveats = pilot.id === 'omp'
        ? ['experimental', 'Installation, models, credentials and trust decisions remain operator-owned.', limitation]
        : ['experimental', 'global skill paths remain unresolved', 'Offline conformance is pinned to local CLI `1.1.26` observation', limitation, 'Installation, authentication, model selection and permissions remain operator-owned.'];
      const c = { cta: pilot.cta, destination: 'telegram' as const, requiredLiterals: pilot.requiredLiterals, forbiddenLiterals: pilot.forbiddenLiterals,
        limitationPlacements: caveats.map(limitation => ({ action, limitation })) };
      // These are proposed historical excerpts, not current provider qualification.
      const b = brief(await fixture('brief'));
      const result = await applyWritingChannel(pilot.proposed, { ...request, channel: 'social', brief: b, constraints: c });
      expect(result.channelCheck.valid).toBe(true); expect(result.posts).toHaveLength(1);
      for (const text of [pilot.proposed + '\n\n' + limitation, pilot.proposed.replace(limitation, '') + '\n\n' + limitation, pilot.proposed + '\n\nThe campaign should claim universal support.']) {
        const invalid = await applyWritingChannel(text, { ...request, channel: 'social', brief: b, constraints: c });
        expect(invalid.posts).toEqual([]); expect(invalid.channelCheck.valid).toBe(false);
      }
    }
  });
});
