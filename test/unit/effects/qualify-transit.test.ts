// Public writer, consent, protected evidence and refusal paths in an isolated account.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync, symlinkSync, unlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { publicRegistrationFixture } from '../../fixtures/effects/public-registration.js';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { enableTransitQualificationFixture } from '../../fixtures/effects/transit-qualification.js';
import { parseTransitArguments, qualifyTransit, main } from '../../../tools/security/qualify-transit.mjs';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { transitResourcesDigest, registeredTransitCa } from '../../../src/effects/host-registry/transit-qualification.js';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { printTransitHandoff, transitHandoff } from '../../../tools/security/transit/handoff.mjs';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { canonicalBytes } from '../../../src/effects/host-registry/json.mjs';
import { sourceRegistrationScope } from '../../../src/effects/host-registry/source-registration.js';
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
it.each(['account', 'account-nested', 'security', 'qualification', 'workspace-root', 'workspace', 'other-workspace', 'symlink', 'workspace-symlink'])(
  'refuses reserved %s evidence before consent, network or writes', async kind => {
    const account = join(h.home, '.config/aiwg'), security = join(account, 'security');
    const paths: Record<string, string> = { account, 'account-nested': join(account, 'review'), security, qualification: join(security, 'qualification'),
      'workspace-root': join(h.workspace, '.aiwg'), workspace: join(h.workspace, '.aiwg/review'), 'other-workspace': join(h.home, 'other/.aiwg/evidence'),
      symlink: join(h.home, 'linked-evidence'), 'workspace-symlink': join(h.home, 'linked-workspace') };
    const directory = paths[kind];
    if (kind.includes('symlink')) symlinkSync(kind === 'symlink' ? security : join(h.workspace, '.aiwg'), directory);
    else mkdirSync(directory, { recursive: true, mode: 0o700 });
    const confirm = vi.fn(), before = readdirSync(security), original = await readRegistry();
    await expect(qualifyTransit({ ...options, 'evidence-dir': directory }, { interaction: { confirm } })).rejects.toThrow('TRANSIT_EVIDENCE_DIRECTORY_RESERVED');
    expect(confirm).not.toHaveBeenCalled(); expect(f.operations).toEqual([]);
    expect(readdirSync(security)).toEqual(before); expect((await readRegistry()).digest).toBe(original.digest);
  });
it.each([
  ...TRANSIT_UNSAFE_ENV.map(name => [name, 'synthetic']),
  ['NODE_PATH', '/synthetic'], ['NODE_OPTIONS', '--require synthetic'], ['LD_PRELOAD', '/synthetic'], ['LD_LIBRARY_PATH', '/synthetic'],
  ['DYLD_INSERT_LIBRARIES', '/synthetic'], ['SSLKEYLOGFILE', '/synthetic'], ['AIWG_CONFIG', '/synthetic'],
  [['AIWG', 'EFFECT', 'LEDGER', 'TEST', 'KEY'].join('_'), 'synthetic'], ['NODE_USE_ENV_PROXY', '1'], ['NODE_DEBUG', 'https'],
  ['NODE_TLS_REJECT_UNAUTHORIZED', '0'], ['AIWG_ROLE_BOUNDARY', ''],
])('preflights unsafe %s before context, consent, network or evidence', async (name, value) => {
  vi.stubEnv(name, value); const confirm = vi.fn();
  const contextRead = vi.spyOn(runtime.fs, 'readFileSync');
  await expect(qualifyTransit(options, { interaction: { confirm } })).rejects.toThrow(/UNSAFE_SIGNING_ENVIRONMENT|ROLE_BOUNDARY_REFUSED|OpenBao transit: configuration|Unset /);
  expect(confirm).not.toHaveBeenCalled(); expect(f.operations).toEqual([]); expect(readdirSync(options['evidence-dir'])).toEqual([]);
  expect(contextRead.mock.calls.some(([path]) => String(path).endsWith('key-registry.json'))).toBe(false);
});
it('atomically renames complete evidence files', async () => {
  const rename = vi.spyOn(runtime.fs, 'renameSync');
  await qualifyTransit(options, { interaction: { confirm: async () => {} } });
  const evidenceRenames = rename.mock.calls.filter(([, to]) => String(to).startsWith(options['evidence-dir']));
  expect(evidenceRenames).toHaveLength(2);
  expect(evidenceRenames.every(([from, to]) => String(from).endsWith('.tmp') && String(to).endsWith('.json'))).toBe(true);
  expect(readdirSync(options['evidence-dir']).every(name => name.endsWith('.json'))).toBe(true);
});
it('failed atomic evidence publication leaves no partial report or temporary file', async () => {
  const original = runtime.fs.writeFileSync;
  vi.spyOn(runtime.fs, 'writeFileSync').mockImplementation((...args: any[]) => {
    if (typeof args[0] === 'number') { original(args[0], 'partial'); throw new Error('SYNTHETIC_WRITE_FAILURE'); }
    return (original as any)(...args);
  });
  await expect(qualifyTransit(options, { interaction: { confirm: async () => {} } })).rejects.toThrow('SYNTHETIC_WRITE_FAILURE');
  expect(readdirSync(options['evidence-dir'])).toEqual([]);
});
it('SIGINT aborts measurements, removes the handler and saves no partial evidence', async () => {
  const once = process.once.bind(process); let interrupt: (() => void) | undefined;
  vi.spyOn(process, 'once').mockImplementation(((name: string, callback: any) => {
    if (name === 'SIGINT') { interrupt = callback; return process; }
    return once(name, callback);
  }) as any);
  const remove = vi.spyOn(process, 'removeListener'), previous = f.state.intercept;
  f.state.intercept = (path, response) => { if (path.includes('/sys/health')) interrupt!(); return previous(path, response); };
  await expect(qualifyTransit(options, { interaction: { confirm: async () => {} } })).rejects.toThrow('TRANSIT_QUALIFICATION_CANCELLED');
  expect(remove).toHaveBeenCalledWith('SIGINT', interrupt);
  expect(readdirSync(options['evidence-dir'])).toEqual([]); expect(f.operations.some(op => op.includes('/sign/'))).toBe(false);
  expect((await readRegistry()).registry.providers.find(p => p.id === f.provider.id)?.qualification).toBeNull();
});
it('grant-required stages a measured accepted record and an executable grant handoff without registering', async () => {
  const before = await readRegistry(); before.registry.projects[0].adminPolicy = 'grant-required';
  writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), canonicalBytes(before.registry));
  const staged = await readRegistry(), words: string[] = [], displays: string[] = [];
  const result = await qualifyTransit(options, { interaction: { confirm: async (display: string, word: string) => { displays.push(display); words.push(word); } } });
  expect(result.status).toBe('not-yet-registered'); expect(result.exitCode).toBe(0);
  expect(result.registrationCommand).toContain('aiwg effect keys register');
  expect(result.registrationCommand).toBe(`aiwg effect keys register --workspace ${h.workspace} --grant "$GRANT"`);
  expect(result.registrationPreviewCommand).toContain(result.record.path); expect(result.registrationPreviewCommand).toContain('--record-kind qualification');
  expect(result.registrationPreviewCommand).toContain(staged.digest); expect(result.registrationPreviewCommand).toContain('--dry-run');
  expect(words).toEqual(['qualify-transit', 'accept-qualification']); expect(displays[0]).toContain('Grant-required');
  const printed = printTransitHandoff(result); expect(printed).toContain('aiwg_authorization_grant_request');
  expect(printed).toContain('--grant'); expect(printed).not.toContain('--interactive');
  expect((await readRegistry()).digest).toBe(staged.digest); expect(readFileSync(result.record.path).length).toBeGreaterThan(0);
});
it('prints the accepted saved path even when final registration consent fails', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true), stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const args = Object.entries(options).flatMap(([name, value]) => name === 'interactive' ? ['--interactive'] : ['--' + name, String(value)]);
  const status = await main(args, { interaction: { confirm: async (_display: string, word: string) => {
    if (word.startsWith('sha256:')) throw new Error('OPERATOR_CONSENT_DECLINED');
  } } });
  expect(status).toBe(2); expect(stderr).toHaveBeenCalledWith('OPERATOR_CONSENT_DECLINED\n');
  const records = readdirSync(options['evidence-dir']).map(name => join(options['evidence-dir'], name));
  const record = records.find(path => JSON.parse(readFileSync(path, 'utf8')).kind === 'transit')!;
  expect(record).toBeTruthy(); const printed = stdout.mock.calls.flat().join(''); expect(printed).toContain(record);
  expect(printed).toContain('--interactive'); expect(printed).not.toContain('--grant'); expect(printed).not.toContain('Obtain a grant');
  expect((await readRegistry()).registry.providers.find(p => p.id === f.provider.id)?.qualification).toBeNull();
});
it('requalifies stale runtime evidence on an active binding without changing pins, routine or ledger history', async () => {
  const confirm = async () => {};
  const initial = await qualifyTransit(options, { interaction: { confirm } });
  writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
  for (const command of ['enroll', 'init']) {
    const args = [command, '--workspace', h.workspace, '--subsystem', 'job'];
    if (command === 'enroll') args.push('--routine-ref', f.provider.id);
    const result = await h.run([...args, '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
    expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  }
  await expect(qualifyTransit(options)).rejects.toThrow('TRANSIT_ALREADY_QUALIFIED');
  const before = await readRegistry(), previous = process.version;
  const snapshots = (root: string): Record<string, string> => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(row => row.isFile()).map(row => { const path = join(row.parentPath, row.name); return [path, digest(readFileSync(path))]; }));
  const ledgerBefore = snapshots(join(h.workspace, '.aiwg/effects'));
  const oldProvider = before.registry.providers.find(p => p.id === f.provider.id)!;
  const displays: string[] = [];
  try {
    Object.defineProperty(process, 'version', { value: 'v99.0.0', configurable: true });
    expect(() => registeredTransitCa(oldProvider as any, before.registry)).toThrow('TRANSIT_QUALIFICATION_CHANGED');
    const result = await qualifyTransit(options, { interaction: { confirm: async (display: string) => { displays.push(display); } } });
    expect(result.status).toBe('completed'); expect(result.record.digest).not.toBe(initial.record.digest);
    const after = await readRegistry(), provider = after.registry.providers.find(p => p.id === f.provider.id)!;
    expect(provider).toEqual({ ...oldProvider, qualification: { digest: result.record.digest } });
    expect(after.registry.projects).toEqual(before.registry.projects); expect(snapshots(join(h.workspace, '.aiwg/effects'))).toEqual(ledgerBefore);
    expect(() => registeredTransitCa(provider as any, after.registry)).not.toThrow();
    expect(displays[0]).toContain('requalification'); expect(displays[0]).toContain(`${before.registry.projects[0].id}/job`);
    const plan = JSON.parse(displays.at(-1)!).plan;
    expect(plan.transitQualification).toMatchObject({ action: 'requalification', previousDigest: initial.record.digest,
      bindings: [{ projectId: before.registry.projects[0].id, subsystem: 'job' }] });
    expect(plan.inputPreimages).toContainEqual({ path: join(h.home, '.config/aiwg/security/qualification', initial.record.digest.slice(7) + '.json'), digest: initial.record.digest });
    await expect(qualifyTransit(options)).rejects.toThrow('TRANSIT_ALREADY_QUALIFIED');
  } finally { Object.defineProperty(process, 'version', { value: previous, configurable: true }); }
});

async function activateTransit() {
  const initial = await qualifyTransit(options, { interaction: { confirm: async () => {} } });
  writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
  const result = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'job', '--routine-ref', f.provider.id,
    '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
  expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  return { initial, priorPath: join(h.home, '.config/aiwg/security/qualification', initial.record.digest.slice(7) + '.json') };
}
it.each(['file', 'directory', 'reappeared'])('requalifies proven missing prior evidence: %s', async fault => {
  const { initial, priorPath } = await activateTransit(), bytes = readFileSync(priorPath);
  if (fault === 'directory') rmSync(join(h.home, '.config/aiwg/security/qualification'), { recursive: true });
  else unlinkSync(priorPath);
  const before = await readRegistry(); let absentPlan = false;
  const run = () => qualifyTransit(options, { interaction: { confirm: async (display: string, word: string) => {
    if (!word.startsWith('sha256:')) return;
    const plan = JSON.parse(display).plan;
    expect(plan.inputPreimages).toContainEqual({ path: priorPath, digest: null }); absentPlan = true;
    if (fault === 'reappeared') writeFileSync(priorPath, bytes, { mode: 0o600 });
  } } });
  if (fault === 'reappeared') {
    await expect(run()).rejects.toThrow(/TRANSIT_ALREADY_QUALIFIED|TRANSIT_REQUALIFICATION_PLAN_CHANGED|PROPOSAL_INPUT_CHANGED/);
    expect((await readRegistry()).digest).toBe(before.digest);
  } else {
    const result = await run(); expect(result.status).toBe('completed'); expect(result.record.digest).not.toBe(initial.record.digest);
    const after = await readRegistry(), provider = after.registry.providers.find(p => p.id === f.provider.id)!;
    expect(() => registeredTransitCa(provider as any, after.registry)).not.toThrow();
    expect(after.registry.projects).toEqual(before.registry.projects);
  }
  expect(absentPlan).toBe(true);
});
it('refuses unsafe prior evidence before consent or consuming authentication sessions', async () => {
  const { priorPath } = await activateTransit(); chmodSync(priorPath, 0o644); f.operations.length = 0;
  const confirm = vi.fn();
  await expect(qualifyTransit(options, { interaction: { confirm } })).rejects.toThrow('REGISTRY_FILE_UNSAFE');
  expect(confirm).not.toHaveBeenCalled(); expect(f.operations).toEqual([]);
});
it('recovers an already-imported valid unbound record by measuring prospective enrollment', async () => {
  const initial = await qualifyTransit(options, { interaction: { confirm: async () => {} } });
  const view = await readRegistry(), provider = view.registry.providers.find(p => p.id === f.provider.id)!;
  const record = JSON.parse(readFileSync(initial.record.path, 'utf8'));
  record.resourcesDigest = transitResourcesDigest(view.registry, provider as any);
  const bytes = canonicalBytes(record), hash = digest(bytes); provider.qualification = { digest: hash };
  writeFileSync(join(h.home, '.config/aiwg/security/qualification', hash.slice(7) + '.json'), bytes, { mode: 0o600 });
  writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), canonicalBytes(view.registry));
  expect(() => registeredTransitCa(provider as any, view.registry)).not.toThrow();
  expect((await qualifyTransit(options, { interaction: { confirm: async () => {} } })).status).toBe('completed');
});
it('prints a native grant command for each of two grant-required consumers and applies by plan', async () => {
  const view = await readRegistry(), first = view.registry.projects[0];
  first.adminPolicy = 'grant-required'; first.routine.job = { providerRef: f.provider.id };
  first.dormantSubsystems = first.dormantSubsystems.filter(s => s !== 'job');
  const sibling = structuredClone(first); sibling.id = 'second'; sibling.project = 'second';
  const second = join(h.home, 'second'); mkdirSync(join(second, '.aiwg'), { recursive: true, mode: 0o700 });
  sibling.workspace = directoryIdentity(second); sibling.artifactRoot = directoryIdentity(join(second, '.aiwg'));
  view.registry.projects.push(sibling);
  writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), canonicalBytes(view.registry));
  const result = await qualifyTransit(options, { interaction: { confirm: async () => {} } });
  expect(result.status).toBe('not-yet-registered');
  expect(result.registrationGrantCommands.map((r: any) => r.projectId).sort()).toEqual([first.id, sibling.id].sort());
  for (const project of [first, sibling]) expect(result.registrationGrantCommands).toContainEqual(expect.objectContaining({
    workspace: project.workspace.path, tool: 'aiwg_authorization_grant_request', arguments: expect.objectContaining({
      actionDigest: '$PLAN', targets: [`repo:${project.project}`], categories: ['admin.effect-keys.write'] }) }));
  expect(result.registrationCommand).toBe(`aiwg effect keys register --workspace ${h.workspace} --authorize "$PLAN"`);
  const parsed = parseRegistryArgs(['--workspace', h.workspace, '--authorize', `sha256:${'1'.repeat(64)}`]);
  expect(parsed.flags.has('grant')).toBe(false); expect(parsed.flags.has('authorize')).toBe(true);
  const printed = printTransitHandoff(result);
  expect(printed.match(/Grant command for /g)).toHaveLength(2);
  expect(printed).toContain(sibling.workspace.path); expect(printed).toContain('--authorize'); expect(printed).not.toContain('--interactive');
});
it.each(['token-file', 'approle'])('refuses mixed-policy %s consumers before consent, authentication, measurement or evidence, naming their policies', async method => {
  const view = await readRegistry(), first = view.registry.projects[0];
  first.adminPolicy = 'grant-required'; first.routine.job = { providerRef: f.provider.id };
  first.dormantSubsystems = first.dormantSubsystems.filter(s => s !== 'job');
  const sibling = structuredClone(first); sibling.id = 'terminal-project'; sibling.project = 'terminal-project';
  sibling.adminPolicy = 'terminal-or-grant'; sibling.ceilingPreimages = [];
  const second = join(h.home, 'second'); mkdirSync(join(second, '.aiwg'), { recursive: true, mode: 0o700 });
  sibling.workspace = directoryIdentity(second); sibling.artifactRoot = directoryIdentity(join(second, '.aiwg'));
  view.registry.projects.push(sibling);
  if (method === 'approle') {
    view.registry.tools.push({ id: 'native', path: process.execPath, digest: `sha256:${'1'.repeat(64)}`, version: 'fixture', ownerUid: process.getuid!(), mode: 0o755, dependencies: [] });
    for (const id of ['role-id', 'secret-id']) view.registry.credentialInputs.push({ id, kind: 'native', service: 'aiwg.effect-signing.inputs', account: `input/${id}`, toolRef: 'native' });
    const provider = view.registry.providers.find(p => p.id === f.provider.id)!;
    if (provider.kind !== 'transit') throw new Error('fixture provider');
    provider.auth = { method: 'approle', mount: 'approle', role: 'signer', roleIdRef: 'role-id', secretIdRef: 'secret-id', maxTtlSeconds: 60, secretIdUseBudget: 9, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
    view.registry.jevRefusals.push({ kind: 'approle', origin: provider.origin, authMount: 'approle', role: 'signer' });
  }
  writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), canonicalBytes(view.registry));
  const before = await readRegistry(), confirm = vi.fn();
  await expect(qualifyTransit(options, { interaction: { confirm } })).rejects.toThrow(/TRANSIT_MIXED_ADMIN_POLICIES:.*grant-required.*terminal-or-grant/);
  expect(() => transitHandoff(view.registry, sourceRegistrationScope(view.registry, first.id, f.provider.id), h.workspace, [], String))
    .toThrow('TRANSIT_MIXED_ADMIN_POLICIES');
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const args = Object.entries(options).flatMap(([key, value]) => value === true ? ['--' + key] : ['--' + key, String(value)]);
  expect(await main(args, { interaction: { confirm } })).toBe(2);
  expect(stderr.mock.calls.flat().join('')).toContain('TRANSIT_MIXED_ADMIN_POLICIES');
  for (const project of [first, sibling]) {
    expect(stderr.mock.calls.flat().join('')).toContain(project.id);
    expect(stderr.mock.calls.flat().join('')).toContain(project.adminPolicy);
  }
  expect(confirm).not.toHaveBeenCalled(); expect(f.operations).toEqual([]);
  expect(readdirSync(options['evidence-dir'])).toEqual([]); expect((await readRegistry()).digest).toBe(before.digest);
});
it('help documents per-project grants, saved-plan application and mixed-policy preflight', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  expect(await main(['--help'])).toBe(0);
  const help = stdout.mock.calls.flat().join('');
  for (const text of ['per-project aiwg_authorization_grant_request', '--grant "$GRANT"', '--authorize "$PLAN"', 'TRANSIT_MIXED_ADMIN_POLICIES']) expect(help).toContain(text);
  expect(f.operations).toEqual([]);
});
