// Regressions for the first-time operator journey, using temporary synthetic account metadata.
import { readFileSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import * as proposalSelection from '../../../src/effects/host-registry/proposal-selection.js';
import { EffectLedgerError } from '../../../src/effects/errors.js';
import { authoringOptions } from '../../../src/cli/handlers/trust-authoring.js';
import { createEffectHandler } from '../../../src/cli/handlers/effect.js';
import { hiddenRegistryFlags, shellCommand } from '../../../src/effects/host-registry/arguments.js';
import { publicWorkerChannel } from '../../../src/security/trust-host-read.mjs';
import { trustSetupGuidance } from '../../../src/security/trust-setup-guidance.js';
import { hostResult } from '../../../src/security/trust-authoring-report.js';
import { bootstrapCurrentTrustRoot } from '../../../src/effects/host-registry/current-root.js';
import { installAcceptedTrust } from '../../../src/security/trust-paired-installer.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import { sha256 } from '../../../src/security/artifact-trust.js';
let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', h.home + '/.config/aiwg'); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const effect = (args: string[]) => createEffectHandler().execute({ cwd: h.workspace, args: ['keys', ...args] } as any);

it('explains absent signing setup in authoring, bootstrap and repin without changing refusal codes', async () => {
  rmSync(h.registryFile);
  const before = treeBytes(h.home);
  const commands = [h.initArgs().concat('--dry-run'),
    ['trust', 'bootstrap', '--workspace', h.workspace, '--expected-registry-digest', 'absent', '--dry-run'],
    ['trust', 'repin', '--workspace', h.workspace, '--dry-run']];
  for (const args of commands) {
    const text = await h.text(args), json = await h.text([...args, '--json']);
    expect(JSON.parse(json.message!).reason).toBe('HOST_ACCEPTANCE_UNAVAILABLE');
    expect(text.exitCode).not.toBe(0);
    expect(text.message).toContain("This project isn't set up for signing on this computer yet.");
    expect(text.message).toContain(`Next: ${shellCommand(['aiwg', 'effect', 'keys', 'status', '--workspace', h.workspace])}`);
  }
  expect(treeBytes(h.home)).toEqual(before);
});

it('init uses the status not-enrolled reason and exact adopt guidance in text and JSON', async () => {
  rmSync(h.registryFile);
  const status = JSON.parse((await effect(['status', '--workspace', h.workspace, '--json'])).message!);
  const before = treeBytes(h.home);
  const args = ['init', '--workspace', h.workspace, '--subsystem', 'custom', '--dry-run'];
  const text = await effect(args);
  const implicit = await effect(['init', '--subsystem', 'custom', '--dry-run']);
  expect(implicit.message).toBe(text.message);
  const json = JSON.parse((await effect([...args, '--json'])).message!);
  expect(json.reason).toBe(status.reason); expect(json.remediationArgv).toEqual(status.remediationArgv);
  expect(text.exitCode).toBe(status.exitCode);
  expect(text.message).toContain("This project can't sign approvals:");
  expect(text.message).toContain(`Next: ${shellCommand(status.remediationArgv)}`);
  expect(text.message).not.toContain('{'); expect(text.message).not.toContain('REGISTRY_SCHEMA_INVALID');
  expect(treeBytes(h.home)).toEqual(before);
});

it.each(['init', 'enroll'])('maps lowercase ledger categories to uppercase refusal codes for %s', async verb => {
  vi.spyOn(proposalSelection, 'selectedProposal').mockRejectedValue(new EffectLedgerError('usage', 'Synthetic signing prerequisite', 'host-adoption-required'));
  const result = await effect([verb, '--workspace', h.workspace, '--subsystem', 'custom', '--dry-run', '--json']);
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(result.message!).reason).toBe('HOST_ADOPTION_REQUIRED');
});

it('register asks for its record kind first, discloses no independent check and points to inspection', async () => {
  rmSync(h.registryFile);
  const result = await effect(['register', '--dry-run']);
  expect(result.exitCode).toBe(2);
  expect(result.message).toContain('Supply --record-kind');
  expect(result.message).toContain('No independent check.');
  expect(result.message).toMatch(/Next: aiwg effect keys inspect --workspace \S+ --format json/);
  expect(result.message).not.toContain('REGISTRY_OPERATION_NOT_IMPLEMENTED');
  const help = await effect(['--help']);
  expect(help.message).toContain('aiwg effect keys register --workspace ABS --record-kind tool|credential-input|provider|qualification');
  expect(help.message).toContain('--record-file ABS --expected-registry-digest sha256:HEX [--dry-run]');
});

it('signed inspection recommends accepted bootstrap syntax and preview explains the complete install', async () => {
  await h.init(); await h.attach();
  const inspected = await h.run(['trust', 'inspect', '--file', h.file('root.json')]);
  const next = inspected.result.remediationArgv;
  expect(next.slice(0, 4)).toEqual(['aiwg', 'verify', 'trust', 'bootstrap']);
  expect(next).not.toContain('--pin-source'); expect(next).not.toContain('--ack-same-computer');
  const digest = sha256(readFileSync(h.file('root.json')));
  const text = await h.text(['trust', 'inspect', '--file', h.file('root.json')]);
  const nextLine = text.message!.split('\n').find(line => line.startsWith('Next:'))!;
  expect(nextLine).not.toContain(digest);
  expect(nextLine).not.toMatch(/--first-enrollment|--ack-first-enrollment-no-admin/);
  expect(nextLine).toContain('REPLACE_WITH_SEPARATELY_CHECKED_SHA256');
  expect(next[next.indexOf('--fingerprint') + 1]).toBe('REPLACE_WITH_SEPARATELY_CHECKED_SHA256');
  expect(text.message).toContain(`Trust file fingerprint: sha256:${digest}`);
  expect(text.message).toContain('Bootstrap will ask for first-enrollment acknowledgements because');
  expect(text.message!.match(/separately trusted route/g)).toHaveLength(1);
  const filled = next.map(arg => arg === 'REPLACE_WITH_SEPARATELY_CHECKED_SHA256' ? digest : arg);
  filled.push('--first-enrollment', '--ack-first-enrollment-no-admin');
  const preview = await h.text(filled.slice(2));
  expect(preview.exitCode, preview.message).toBe(0);
  for (const detail of ['PLAN_PREPARED', 'Will install trust root v1.', `sha256:${sha256(readFileSync(h.file('root.json')))}`,
    'custodian group "joe"', 'Parent "root"', 'Key "operator" may approve', 'One-person root: there is no independent check.']) expect(preview.message).toContain(detail);
  const apply = preview.message!.split('\nNext: ')[1];
  expect(apply).toBe(shellCommand(filled.filter(arg => arg !== '--dry-run')));
  // Execute the exact printed command through the parser, reaching the real terminal guard.
  const refused = await h.text(filled.slice(2).filter(arg => arg !== '--dry-run'));
  expect(refused.message).toContain('FOREGROUND_TERMINAL_REQUIRED');
});

it('help covers every authoring option and user-facing registry parser flag with public syntax', async () => {
  const trust = (await h.text(['trust', '--help'])).message!;
  for (const flags of Object.values(authoringOptions)) for (const flag of flags) expect(trust, flag).toContain(flag);
  expect(trust).not.toMatch(/draft-init|draft-next|inspect-file|inspect-bytes/);
  const registry = (await effect(['--help'])).message!;
  const parser = readFileSync('src/effects/host-registry/arguments.ts', 'utf8').split('export interface RegistryArgs')[0];
  const flags = [...parser.matchAll(/new Set\(\[([\s\S]*?)\]\)/g)].flatMap(match => [...match[1].matchAll(/'([a-z][a-z0-9-]*)'/g)].map(flag => flag[1]));
  const hidden = ['enable-strict', 'all-writers-upgraded', 'provision']; // Refusals are documented in help as unavailable.
  for (const flag of flags.filter(flag => !(hiddenRegistryFlags as readonly string[]).includes(flag))) expect(registry + trust, flag).toContain('--' + flag);
  for (const flag of hidden) expect(registry).toContain('--' + flag);
  for (const command of ['adopt', 'inspect', 'status', 'init', 'repin']) expect(registry).toContain(command);
});

it.each([
  ['trust'], ['trust', 'draft'], ['trust', 'draft', 'init'], ['trust', 'draft', 'next'],
  ['trust', 'inspect'], ['trust', 'export-signing-bytes'], ['trust', 'attach-signature'],
  ['trust', 'bootstrap'], ['trust', 'update'], ['trust', 'repin'], ['trust', 'status'],
])('public help for %s lists concrete trust syntax', async (...args) => {
  const result = await h.text([...args, '--help']);
  expect(result.exitCode).toBe(0);
  expect(result.message).toContain('aiwg verify trust draft init --out FILE');
  expect(result.message).toContain('Install a first signed root');
  expect(result.message).not.toMatch(/draft-init|draft-next|inspect-file|inspect-bytes/);
});
it.each(['adopt', 'inspect', 'status', 'init', 'rebind', 'enroll'])('public keys %s help lists adoption and inspection syntax', async verb => {
  const result = await effect([verb, '--help']);
  expect(result.exitCode).toBe(0);
  expect(result.message).toContain('aiwg effect keys adopt --workspace ABS');
  expect(result.message).toContain('aiwg effect keys inspect --workspace ABS');
  // Public registration of tool, credential-input, provider and qualification records (#5015, #5034) is listed.
  expect(result.message).toContain('aiwg effect keys register --workspace ABS --record-kind tool|credential-input|provider|qualification');
});

it('expired signed inspection recommends a later expiry and signing again, never bootstrap', async () => {
  await h.init(); await h.attach();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2100-01-01T00:00:00Z'));
    const result = await h.text(['trust', 'inspect', '--file', h.file('root.json')]);
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain('create a new draft with a later expiry and have it signed again.');
    expect(result.message).not.toContain('bootstrap');
    const bytes = readFileSync(h.file('root.json'));
    const installed = await installAcceptedTrust({ operation: 'bootstrap', workspace: h.workspace,
      args: ['--workspace', h.workspace, '--root', h.file('root.json'), '--fingerprint', sha256(bytes),
        '--expected-registry-digest', (await readJevRegistry())!.digest, '--first-enrollment', '--ack-first-enrollment-no-admin', '--interactive', '--dry-run'] });
    expect(installed.reason).toBe('HOST_ROOT_EXPIRED');
    expect(installed.reasonDetail).toContain('create a new draft with a later expiry and have it signed again');
    expect(installed.reasonDetail).not.toContain('repin');
    expect(() => bootstrapCurrentTrustRoot(bytes, sha256(bytes), 'accepted')).toThrow(/HOST_ROOT_EXPIRED:.*repin with the previous accepted pair/);
  } finally { vi.useRealTimers(); }
});

it('inspection does not recommend bootstrap when the project already has an accepted root', async () => {
  await h.init(); await h.attach();
  const digest = sha256(readFileSync(h.file('root.json')));
  h.registry.projects[0].acceptedRoot = { rootSha256: digest, version: 1 }; h.save();
  const inspected = await h.run(['trust', 'inspect', '--file', h.file('root.json')]);
  expect(inspected.response.exitCode).toBe(0);
  expect(inspected.result.remediationArgv).not.toContain('bootstrap');
  expect(inspected.result.remediationArgv.slice(0, 4)).toEqual(['aiwg', 'effect', 'keys', 'status']);
});

it('setup guidance preserves redaction on worker channels at the shared result seam', () => {
  const result = hostResult('install', 'HOST_ACCEPTANCE_UNAVAILABLE', 2);
  vi.stubEnv('AIWG_ROLE_BOUNDARY', 'worker');
  result.redacted = publicWorkerChannel();
  expect(result.redacted).toBe(true);
  trustSetupGuidance(result, h.workspace);
  expect(result.remediationArgv).toEqual([]);
  expect(result.reasonDetail).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain(h.workspace);
});

it('shipping security docs describe current help and previews without worker-local references', () => {
  const operations = readFileSync('docs/security/artifact-trust-operations.md', 'utf8');
  const threatModel = readFileSync('docs/security/tiered-authorization-threat-model.md', 'utf8');
  expect(operations).not.toMatch(/\.worker\/|this tree's built CLI/);
  expect(threatModel).not.toMatch(/help omits grammar|install preview text is terse/);
  expect(threatModel).toContain('Help lists concrete command grammar');
  expect(threatModel).toContain('install previews show the root fingerprint, version, custodians and delegations');
});

it('an expired saved bootstrap preview without an accepted root also asks for re-signing', async () => {
  await h.init(); await h.attach();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2098-12-31T23:59:50Z'));
    const preview = await installAcceptedTrust({ operation: 'bootstrap', workspace: h.workspace,
      args: ['--workspace', h.workspace, '--root', h.file('root.json'), '--fingerprint', sha256(readFileSync(h.file('root.json'))),
        '--expected-registry-digest', (await readJevRegistry())!.digest, '--first-enrollment', '--ack-first-enrollment-no-admin', '--interactive', '--dry-run'] });
    expect(preview.exitCode, preview.reasonDetail).toBe(0);
    vi.setSystemTime(new Date('2099-01-01T00:00:00Z'));
    const refused = await installAcceptedTrust({ operation: 'bootstrap', workspace: h.workspace,
      args: ['--workspace', h.workspace, '--authorize', preview.planDigest!] });
    expect(refused.reason).toBe('HOST_ROOT_EXPIRED');
    expect(refused.reasonDetail).toContain('create a new draft with a later expiry and have it signed again');
    expect(refused.reasonDetail).not.toContain('repin');
    expect((await readJevRegistry())!.registry.projects[0].acceptedRoot).toBeNull();
  } finally { vi.useRealTimers(); }
});
