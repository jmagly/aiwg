// Audit signed-role skill routing, human boundaries, state coverage and shipped command grammar.
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildIndex } from '../../../src/artifacts/index-builder.js';
import { discoverCapability } from '../../../src/artifacts/query-engine.js';
import { createEffectHandler } from '../../../src/cli/handlers/effect.js';
import { artifactVerifyHandler } from '../../../src/cli/handlers/artifact-verify.js';
import { authoringOptions } from '../../../src/cli/handlers/trust-authoring.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { HELP as transitHelp, parseTransitArguments } from '../../../tools/security/qualify-transit.mjs';

const root = resolve(import.meta.dirname, '../../..');
const base = 'agentic/code/addons/aiwg-utils/skills';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const files = ['aiwg-doctor/SKILL.md', 'steward/SKILL.md', 'aiwg-steward-quickref/SKILL.md',
  'aiwg-doctor/references/signed-roles.md', 'steward/references/signed-roles.md'];
const texts = files.map(file => read(`${base}/${file}`));
const doctor = texts[3], journey = texts[4];
// Only executable examples and inline commands are commands; refusal prose is not an instruction.
function commands(text: string): string[] {
  const joined = text.replace(/\\\n\s*/g, ' ');
  return [...new Set([
    ...[...joined.matchAll(/^\s*(aiwg [^\n`]+)$/gm)].map(match => match[1].trim()),
    ...[...joined.matchAll(/`(aiwg [^`\n]+)`/g)].map(match => match[1]),
  ])];
}
const argv = (command: string) => command.match(/"[^"]*"|'[^']*'|[^\s]+/g)!.map(word => word.replace(/^["']|["']$/g, ''));
function unsafe(command: string): boolean {
  const args = argv(command);
  return args.some(arg => ['--authorize', '--grant', '--interactive'].includes(arg))
    || /\b(?:adopt|sign|bootstrap|repin)\b/.test(command) && !args.includes('--dry-run') && !args.includes('--help');
}

describe('signed-roles skill guardrails (#5050)', () => {
  it('signed_roles_no_authorization_or_implicit_consent', () => {
    for (const text of texts) {
      // Other steward workflows retain their own installation semantics.
      for (const command of commands(text).filter(c => /^aiwg (?:effect keys|verify trust)\b/.test(c))) {
        expect(unsafe(command), command).toBe(false);
      }
    }
    for (const command of ['aiwg effect keys adopt --workspace /project',
      'aiwg verify trust bootstrap --dry-run --interactive',
      'aiwg verify trust update --authorize sha256:abc --dry-run',
      'aiwg effect keys enroll --grant grant-1 --dry-run', 'aiwg verify trust repin']) expect(unsafe(command), command).toBe(true);
  });

  it('signed_roles_only_reads_or_previews_and_no_key_reads', () => {
    for (const text of [doctor, journey]) {
      for (const command of commands(text)) {
        expect(command, command).toMatch(/(?:--dry-run|--help)|^aiwg (?:effect keys (?:status|inspect)|verify trust (?:status|inspect))\b/);
      }
      expect(text).toContain('Never read key files');
      expect(text).not.toMatch(/(?:cat|head|tail|less|more|readFile(?:Sync)?)\s*\(?\s*["']?[^\n]*(?:\.key\b|private[-_]key|credential)/i);
      expect(text).not.toMatch(/openssl\s+\S+[^\n]*-(?:sign|inkey)\b/);
      expect(text).toContain('Human only');
    }
  });

  it('signed_roles_preserves_all_human_stops_and_platform_limits', () => {
    for (const text of [doctor, journey]) {
      for (const required of ['Windows', 'macOS', 'Containers', 'no independent check', 'no lost-root-key recovery',
        'native MCP confirmation', 'strict approval enrollment', 'remediationArgv']) expect(text.replace(/\s+/g, ' ').toLowerCase()).toContain(required.toLowerCase());
    }
    for (const required of ['Never fill the', 'separately trusted route', 'There is no finalize command',
      'The completing attachment finalizes', 'Stop at grant creation', 'Never run adoption']) expect(journey).toContain(required);
    const headings = [...journey.matchAll(/^## \d+\. (.*)$/gm)].map(match => match[1]);
    expect(headings).toHaveLength(9);
    for (const [i, word] of ['Check', 'adoption', 'draft', 'export', 'signing', 'attachment', 'fingerprint', 'bootstrap', 'initialization'].entries()) {
      expect(headings[i].toLowerCase()).toContain(word.toLowerCase());
    }
    expect(texts[0]).toContain('aiwg effect keys status --json');
    expect(texts[0]).toContain('references/signed-roles.md');
    expect(texts[1]).toContain('references/signed-roles.md');
  });

  it('signed_roles_covers_every_emitted_status_and_cause_from_source', () => {
    const host = read('src/effects/host-registry/status.ts');
    // Include initial values and every later assignment, including registryState branches.
    const schema = JSON.parse(read('schemas/effects/HostKeyRegistry.v1.schema.json')).$defs.output.properties;
    const allowed = new Set([...schema.status.enum, ...schema.registryState.enum]);
    const emitted = [...host.matchAll(/(?:result\.(?:status|registryState)\s*=\s*|(?:status|registryState):\s*)([^;\n]+)/g)]
      .flatMap(match => [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]))
      .filter(value => allowed.has(value));
    expect(new Set(emitted).size).toBeGreaterThanOrEqual(11);
    for (const state of new Set(emitted)) expect(doctor, state).toContain('`' + state + '`');
    const key = read('src/effects/key-status.ts');
    const states = key.match(/status: ('ready'[\s\S]+?);/)![1] + key.match(/status: KeyProbe\['status'\]([^;]+);/)![1];
    for (const match of states.matchAll(/(['"])(.*?)\1/g)) expect(doctor).toContain('`' + match[2] + '`');
    const causes = ['src/effects/key-status.ts', 'src/effects/key-status-file.ts'].map(read).join('\n');
    for (const match of causes.matchAll(/shortCause:\s*'([^']+)'/g)) expect(doctor).toContain('`' + match[1] + '`');
    const trust = read('src/effects/key-status-trust.ts');
    for (const match of trust.matchAll(/(?:status: |unknown\()'([^']+)'/g)) expect(doctor).toContain('`' + match[1] + '`');
    for (const reason of ['no trust file set up yet', 'no pinned trust state set up yet']) expect(doctor).toContain(reason);
    for (const command of ['chmod 600', 'policy recapture', 'rebind', 'rotate', 'repair-state', 'repin --help']) expect(doctor).toContain(command);
  });
});

describe('signed-roles command and flag audit against shipped help and parsers', () => {
  it('signed_roles_documented_commands_and_flags_are_shipped', async () => {
    const effect = await createEffectHandler().execute({ cwd: root, args: ['keys', '--help'] } as any);
    const trust = await artifactVerifyHandler.execute({ cwd: root, args: ['trust', '--help'] } as any);
    expect(effect.exitCode).toBe(0); expect(trust.exitCode).toBe(0);
    for (const text of [doctor, journey]) {
      for (const match of text.matchAll(/--[a-z][a-z0-9-]*/g)) {
        expect(effect.message! + trust.message! + transitHelp, match[0]).toContain(match[0]);
      }
    }
    // The optional transit qualification is a shipped tool with its own closed grammar.
    const transitCommands = [...(doctor + '\n' + journey).replace(/\\\n\s*/g, ' ')
      .matchAll(/node "\$AIWG_ROOT\/tools\/security\/qualify-transit\.mjs"([^\n`]*)/g)].map(match => match[1].trim());
    expect(transitCommands.length).toBeGreaterThan(0);
    for (const command of transitCommands) {
      const args = argv(command);
      for (const flag of args.filter(arg => /^--[a-z]/.test(arg))) expect(transitHelp, command).toContain(flag);
      // Shell placeholders stand for an absolute path after path flags and a plain ID elsewhere.
      const concrete = args.map((arg, i) => !arg.startsWith('$') ? arg
        : ['--workspace', '--evidence-dir'].includes(args[i - 1]) ? '/abs/' + arg.slice(1).toLowerCase() : 'placeholder-1');
      expect(() => parseTransitArguments(concrete), command).not.toThrow();
    }
    for (const command of commands(doctor + '\n' + journey)) {
      const args = argv(command).slice(1);
      const flags = args.filter(arg => /^--[a-z]/.test(arg));
      if (args[0] === 'effect') {
        expect(args[1]).toBe('keys');
        const verb = args[2] === 'policy' ? 'policy recapture' : args[2];
        if (verb === 'rotate') {
          expect(effect.message).toMatch(/aiwg effect keys\s+list \| init \| rotate/);
          expect(args.slice(3)).toEqual(['--help']); // Legacy rotation has no dry-run flag.
        } else expect(effect.message, command).toContain('aiwg effect keys ' + verb);
        for (const flag of flags) expect(effect.message, command).toContain(flag);
        // Closed registry parser catches unknown flags, values and ungrouped subsystem flags.
        expect(() => parseRegistryArgs(args.slice(verb === 'policy recapture' ? 4 : 3).filter(arg => arg !== '--help')), command).not.toThrow();
      } else if (args[0] === 'verify') {
        expect(args[1]).toBe('trust');
        const verb = args[2] === 'draft' ? 'draft ' + args[3] : args[2];
        expect(trust.message, command).toContain('aiwg verify trust ' + verb);
        const operation = verb === 'draft init' ? 'draft-init' : verb === 'inspect'
          ? args.includes('--signing-bytes') ? 'inspect-bytes' : 'inspect-file' : verb;
        const accepted = authoringOptions[operation];
        for (const flag of flags) {
          expect(trust.message, command).toContain(flag);
          if (accepted && flag !== '--help') expect(accepted, command).toContain(flag);
        }
      } else {
        // config renewal is an emitted argv stem, not a fabricated executable template.
        expect(command).toBe('aiwg config set');
      }
    }
  });
});

describe('signed-roles discovery through a fresh local corpus index', () => {
  let temporaryRoot: string, corpusRoot: string;
  beforeAll(async () => {
    temporaryRoot = mkdtempSync(join(tmpdir(), 'aiwg-signed-roles-discovery-'));
    corpusRoot = join(temporaryRoot, 'corpus'); mkdirSync(corpusRoot);
    cpSync(join(root, 'agentic'), join(corpusRoot, 'agentic'), { recursive: true });
    vi.stubEnv('AIWG_ROOT', corpusRoot); vi.stubEnv('XDG_DATA_HOME', join(temporaryRoot, 'xdg-data'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try { await buildIndex(corpusRoot, { graph: 'framework', force: true, explicit: true }); }
    finally { log.mockRestore(); }
  }, 60_000);
  afterAll(() => { vi.unstubAllEnvs(); rmSync(temporaryRoot, { recursive: true, force: true }); });

  it.each([
    ['approval signing key', 'aiwg-doctor'],
    ["can't sign approvals", 'aiwg-doctor'],
    ['HOST_ADOPTION_REQUIRED', 'aiwg-doctor'],
    ['role signing setup', 'steward'],
    ['Set up signed roles for this project', 'steward'],
    ["Check whether this project can sign approvals and fix what's wrong", 'aiwg-doctor'],
    ['I upgraded and signing stopped. What do I do?', 'aiwg-doctor'],
  ])('routes "%s" to %s first using the local discovery index', async (phrase, name) => {
    const captured: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { captured.push(args.map(String).join(' ')); });
    try { await discoverCapability(corpusRoot, { phrase, graph: 'framework', backend: 'local', json: true, limit: 5 }); }
    finally { log.mockRestore(); }
    const result = JSON.parse(captured.join(''));
    expect(result.results[0]?.name).toBe(name);
    expect(result.results[0]?.path).toContain(`skills/${name}/SKILL.md`);
  });
});
