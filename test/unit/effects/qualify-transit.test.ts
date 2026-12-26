// Public writer, consent, protected evidence and refusal paths in an isolated account.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicRegistrationFixture } from '../../fixtures/effects/public-registration.js';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { enableTransitQualificationFixture } from '../../fixtures/effects/transit-qualification.js';
import { parseTransitArguments, qualifyTransit, main } from '../../../tools/security/qualify-transit.mjs';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
let h: Awaited<ReturnType<typeof publicRegistrationFixture>>, f: Awaited<ReturnType<typeof transitHttpsFixture>>;
let options: any;
beforeEach(async () => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
  for (const key of TRANSIT_UNSAFE_ENV) vi.stubEnv(key, undefined);
  f = await transitHttpsFixture(); enableTransitQualificationFixture(f);
  const token = join(h.home, 'token'), caFile = join(h.home, 'ca.pem'), evidence = join(h.home, 'evidence');
  writeFileSync(token, 'synthetic-borrowed-token', { mode: 0o600 }); writeFileSync(caFile, f.ca, { mode: 0o600 }); mkdirSync(evidence, { mode: 0o700 });
  expect((await h.register('credential-input', { id: 'token', kind: 'private-file', path: token })).exitCode).toBe(0);
  f.provider = { ...f.provider, caFile, auth: { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
  expect((await h.register('provider', f.provider)).exitCode).toBe(0);
  options = parseTransitArguments(['--workspace', h.workspace, '--provider-ref', f.provider.id, '--subsystem', 'job', '--evidence-dir', evidence,
    '--operator', 'fixture operator', '--interactive']);
});
afterEach(async () => { await f?.close(); h?.cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const argv = () => ['--workspace', '/fixture/workspace', '--provider-ref', 'transit-test', '--subsystem', 'job', '--evidence-dir', '/fixture/evidence', '--operator', 'operator', '--interactive'];
it.each(['--token', '--ca', '--accept', '--unknown'])('rejects unrecognized or secret-bearing %s', flag => {
  expect(() => parseTransitArguments([...argv(), flag, 'synthetic-secret'])).toThrow('TRANSIT_ARGUMENTS_INVALID');
});
it.each(['workspace', 'provider-ref', 'subsystem', 'evidence-dir', 'operator', 'interactive'])('requires %s', name => {
  const args = argv(), index = args.indexOf('--' + name); args.splice(index, name === 'interactive' ? 1 : 2);
  expect(() => parseTransitArguments(args)).toThrow('TRANSIT_INTERACTIVE_ARGUMENTS_REQUIRED');
});
it.each(['relative', 'duplicate', 'invalid-subsystem', 'control'])('rejects malformed %s', fault => {
  const args = argv();
  if (fault === 'relative') args[1] = 'relative';
  if (fault === 'duplicate') args.push('--interactive');
  if (fault === 'invalid-subsystem') args[5] = 'invalid';
  if (fault === 'control') args[9] = 'operator\nsecret';
  expect(() => parseTransitArguments(args)).toThrow(/^TRANSIT_[A-Z_]+$/);
});
it('help and headless grammar make no requests, with only uppercase refusal output', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true), stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  expect(await main(['--help'])).toBe(0); expect(stdout).toHaveBeenCalledWith(expect.stringContaining('File routine'));
  expect(await main(argv().slice(0, -1))).toBe(2); expect(stderr).toHaveBeenCalledWith('TRANSIT_INTERACTIVE_ARGUMENTS_REQUIRED\n');
  expect(f.operations).toEqual([]);
});
it('publishes digest-addressed evidence through register qualification, then enrolls', async () => {
  const words: string[] = [];
  const result = await qualifyTransit(options, { interaction: { confirm: async (_display: string, expected: string) => { words.push(expected); } } });
  expect(result.status, JSON.stringify(result.report)).toBe('completed');
  expect(words.slice(0, 2)).toEqual(['qualify-transit', 'accept-qualification']); expect(words.length).toBeGreaterThan(2);
  for (const artifact of [result, result.record]) {
    const bytes = readFileSync(artifact.path); expect(digest(bytes)).toBe(artifact.digest); expect(artifact.path).toContain(artifact.digest.slice(7));
    expect(bytes.toString()).not.toContain('synthetic-borrowed-token');
  }
  const view = await readRegistry(), provider = view.registry.providers.find(p => p.id === f.provider.id)!;
  expect(provider.qualification?.digest).toBe(result.record.digest);
  expect(readFileSync(join(h.home, '.config/aiwg/security/qualification', result.record.digest.slice(7) + '.json'))).toEqual(readFileSync(result.record.path));
  writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
  const enrolled = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'job', '--routine-ref', f.provider.id,
    '--expected-registry-digest', view.digest, '--interactive']);
  expect(enrolled.exitCode, JSON.stringify(enrolled.body)).toBe(0);
});
it('declined foreground consent sends no requests or evidence', async () => {
  const before = await readRegistry();
  await expect(qualifyTransit(options, { interaction: { confirm: async () => { throw new Error('OPERATOR_CONSENT_DECLINED'); } } })).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(f.operations).toEqual([]); expect(readdirSync(options['evidence-dir'])).toEqual([]); expect((await readRegistry()).digest).toBe(before.digest);
});
it('failed measurement saves a report and never offers acceptance or publishes', async () => {
  enableTransitQualificationFixture(f, 'acl'); const before = await readRegistry(), confirm = vi.fn(async () => {});
  const result = await qualifyTransit(options, { interaction: { confirm } });
  expect(result.status).toBe('failed'); expect(confirm).toHaveBeenCalledTimes(1); expect((await readRegistry()).digest).toBe(before.digest);
  expect(readdirSync(options['evidence-dir'])).toHaveLength(1);
});
it.each(['decline', 'expired', 'changed-ca', 'changed-registry'])('refuses %s at acceptance without publishing', async fault => {
  const before = await readRegistry(), now = Date.now();
  await expect(qualifyTransit(options, { interaction: { confirm: async (_display: string, word: string) => {
    if (word !== 'accept-qualification') return;
    if (fault === 'decline') throw new Error('OPERATOR_CONSENT_DECLINED');
    if (fault === 'expired') vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    if (fault === 'changed-ca') writeFileSync(f.provider.caFile, 'changed');
    if (fault === 'changed-registry') await h.register('provider', h.approval());
  } } })).rejects.toThrow(/OPERATOR_CONSENT_DECLINED|TRANSIT_ACCEPTANCE_WINDOW_EXPIRED|TRANSIT_CA_CHANGED|TRANSIT_REGISTRY_CHANGED/);
  expect((await readRegistry()).registry.providers.find(p => p.id === f.provider.id)?.qualification).toBeNull();
  if (fault !== 'changed-registry') expect((await readRegistry()).digest).toBe(before.digest);
});
it('refuses an active subsystem and unsafe evidence directory before network', async () => {
  await expect(qualifyTransit({ ...options, subsystem: 'custom' })).rejects.toThrow('TRANSIT_DORMANT_SUBSYSTEM_REQUIRED');
  chmodSync(options['evidence-dir'], 0o755);
  await expect(qualifyTransit(options)).rejects.toThrow(/REGISTRY_DIRECTORY_MODE|TRANSIT_EVIDENCE_DIRECTORY_UNSAFE/);
  expect(f.operations).toEqual([]);
});
