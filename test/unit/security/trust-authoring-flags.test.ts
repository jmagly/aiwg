// Exercise authoring flag grammars headlessly with exact refusal and nonpublication assertions.
import { createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { testKey } from '../effects/helpers.js';
import { sha256, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { asRoot, parseDraft } from '../../../src/security/trust-authoring.js';

let h: AuthoringFixture;
beforeEach(async () => { h = authoringFixture(); await h.base(); });
afterEach(() => h.cleanup());
const surfaces = ['init', 'next', 'export', 'attach', 'file', 'bytes'] as const;
type Surface = typeof surfaces[number];
function args(surface: Surface): string[] {
  const base = ['--current', h.file('root.json'), '--state', h.file('state.json')];
  if (surface === 'init') return h.initArgs('other.json');
  if (surface === 'next') return ['trust', 'draft', 'next', ...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--out', h.file('next.json'), '--expires-at', '2099-01-01T00:00:00Z'];
  if (surface === 'export') return ['trust', 'export-signing-bytes', '--draft', h.file('draft.json'), '--out', h.file('payload')];
  if (surface === 'attach') return ['trust', 'attach-signature', '--draft', h.file('draft.json'), '--out', h.file('attached.json'), '--identity-id', 'offline',
    '--signature-file', h.file('signature'), '--signature-encoding', 'ed25519-raw', '--payload-sha256', sha256(trustRootSigningBytes(asRoot(parseDraft(readFileSync(h.file('draft.json'))))))];
  if (surface === 'file') return ['trust', 'inspect', '--file', h.file('root.json')];
  return ['trust', 'inspect', '--signing-bytes', h.file('payload')];
}
async function refuses(argv: string[], reason = 'INVALID_AUTHORING_INPUT', exit = 2) {
  const before = treeBytes(h.home);
  const { result, response } = await h.run(argv);
  expect(response.exitCode, response.message).toBe(exit); expect(result.exitCode).toBe(exit);
  expect(result.reason).toBe(reason); expect(result.independentCheck).toBe(false);
  expect(result.authoring).toBeNull(); expect(result.localAuthority).toBe(false);
  expect(treeBytes(h.home)).toEqual(before);
}
describe('P05 common parser matrix on every authoring surface', () => {
  const changes = ['unknown', 'duplicate', 'empty', 'next-flag', 'operand', 'workspace-pair', 'incomplete-pair', 'relative-workspace', 'boolean-value'] as const;
  it.each(surfaces.flatMap(surface => changes.map(change => ({ surface, change }))))('$surface refuses $change without publishing', async ({ surface, change }) => {
    const argv = args(surface), selected = surface === 'file' ? '--file' : surface === 'bytes' ? '--signing-bytes' : '--out';
    if (change === 'unknown') argv.push('--force');
    if (change === 'duplicate') argv.push(selected, h.file('duplicate'));
    if (change === 'empty') { const i = argv.indexOf(selected); argv.splice(i, 2, `${selected}=`); }
    if (change === 'next-flag') { const i = argv.indexOf(selected); argv.splice(i, 2, selected, '--json'); }
    if (change === 'operand') argv.push('extra-operand');
    if (change === 'workspace-pair') argv.push('--workspace', h.workspace, '--current', h.file('root.json'), '--state', h.file('state.json'));
    if (change === 'incomplete-pair') { const i = argv.indexOf('--state'); if (i >= 0) argv.splice(i, 2); else argv.push('--current', h.file('root.json')); }
    if (change === 'relative-workspace') argv.push('--workspace', 'relative');
    if (change === 'boolean-value') argv.push('--json=false');
    await refuses(argv);
  });

  const required: Record<Surface, string[]> = {
    init: ['--out', '--root-key', '--custodian', '--principal', '--role-file', '--agent', '--repo', '--environment', '--expires-at'],
    next: ['--out', '--change', '--delegation-ref', '--expires-at'], export: ['--draft', '--out'],
    attach: ['--draft', '--out', '--identity-id', '--signature-file', '--signature-encoding', '--payload-sha256'],
    file: ['--file'], bytes: ['--signing-bytes'],
  };
  it.each(surfaces.flatMap(surface => required[surface].map(flag => ({ surface, flag }))))('$surface requires $flag explicitly', async ({ surface, flag }) => {
    const argv = args(surface), i = argv.indexOf(flag); argv.splice(i, 2); await refuses(argv);
  });

  it.each(surfaces)('%s supports help with no files or prompts', async surface => {
    const before = treeBytes(h.home), response = await h.text([...args(surface), '--help']);
    expect(response.exitCode).toBe(0); expect(response.message).toContain('No independent check.');
    expect(treeBytes(h.home)).toEqual(before);
  });

  it.each(['init', 'next', 'export', 'attach'] as const)('%s dry-run publishes no files or receipts', async surface => {
    const before = treeBytes(h.home), { response, result } = await h.run([...args(surface), '--dry-run']);
    expect(response.exitCode, response.message).toBe(0); expect(result.authoring!.createdOutput).toBeNull();
    expect(result.localAuthority).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });
});

describe('P05 optional and repeated authoring flags', () => {
  const optionalSingletons = ['--workspace', '--root-threshold', '--issued-at', '--delegation-ref', '--delegation-expires-at', '--host-key-id', '--host-keyring-file', '--approval-ref',
    '--admin-delegation-ref', '--admin-principal', '--admin-host-key-id', '--admin-host-keyring-file', '--admin-approval-ref', '--admin-delegation-expires-at'];
  it.each(optionalSingletons.flatMap(flag => ['empty', 'next-flag', 'duplicate'].map(kind => ({ flag, kind }))))('P05 optional $flag rejects $kind', async ({ flag, kind }) => {
    await refuses([...args('init'), ...(kind === 'empty' ? [`${flag}=`] : kind === 'next-flag' ? [flag, '--json'] : [flag, 'first', flag, 'second'])]);
  });
  const setFlags = ['--admin-category', '--admin-resource', '--ceiling-asset-type', '--ceiling-namespace', '--ceiling-channel', '--ceiling-tier', '--ceiling-category', '--ceiling-repo', '--ceiling-environment', '--ceiling-resource'];
  it.each(setFlags.flatMap(flag => ['empty', 'next-flag'].map(kind => ({ flag, kind }))))('P05 repeated $flag rejects $kind', async ({ flag, kind }) => {
    await refuses([...args('init'), ...(kind === 'empty' ? [`${flag}=`] : [flag, '--json'])]);
  });
  it('P05 repeated ceiling values form a set without widening authority', async () => {
    const result = await h.run([...args('init'), '--ceiling-tier', 'standard', '--ceiling-tier', 'standard']);
    expect(result.response.exitCode, result.response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('other.json'))).signed.root.authorizationScope!.tiers).toEqual(['standard']);
  });
  it.each(['0', '-1', '1.5', 'NaN', '9007199254740992', '01'])('refuses unsafe threshold %s', async value => {
    await refuses([...args('init'), '--root-threshold', value]);
  });
  it.each(['--root-key', '--custodian'])('refuses duplicate repeated ID for %s', async flag => {
    await refuses([...args('init'), flag, flag === '--root-key' ? `offline=${h.file('root.pub')}` : 'offline=Other']);
  });
  it('requires threshold for multiple members and normalizes new ASCII custodians', async () => {
    writeFileSync(h.file('second=public'), createPublicKey(testKey('second-root')).export({ format: 'der', type: 'spki' }));
    const argv = [...args('init'), '--root-key', `second=${h.file('second=public')}`, '--custodian', 'second= Alice '];
    await refuses(argv);
    const { response } = await h.run([...argv, '--root-threshold', '1']);
    expect(response.exitCode, response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('other.json'))).signed.identities.slice(0, 2).map(i => i.independenceGroup)).toEqual(['joe', 'alice']);
  });
  it.each(['--root-key', '--custodian'])('refuses unequal %s ID sets', async flag => {
    const argv = args('init'), i = argv.indexOf(flag); argv[i + 1] = flag === '--root-key' ? `wrong=${h.file('root.pub')}` : 'wrong=Alice'; await refuses(argv);
  });
  it.each(['--out=-', '--force', '--private-key=secret', '--pin=123456', '--now=2026-12-16T00:00:00Z'])('refuses unsupported authoring option %s', async flag => {
    const argv = args('init'); if (flag.startsWith('--out=')) argv.splice(argv.indexOf('--out'), 2); await refuses([...argv, flag]);
  });
  it.each(['--signature-encoding', '--key-id', '--admin-resource'])('rejects incompatible next remove flag %s', async flag => {
    await refuses([...args('next'), flag, 'anything']);
  });
  it('refuses both inspect selectors and display YAML in bytes mode', async () => {
    await refuses([...args('file'), '--signing-bytes', h.file('payload')]);
    await refuses([...args('bytes'), '--role-file', h.file('role.yaml')]);
  });
  it('accepts equals syntax and splits repeated ID pairs only at the first equals', async () => {
    const argv = args('init');
    for (const flag of ['--out', '--custodian']) { const i = argv.indexOf(flag); argv.splice(i, 2, `${flag}=${flag === '--custodian' ? 'offline=Joe=Primary' : h.file('equals.json')}`); }
    const { response } = await h.run(argv); expect(response.exitCode, response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('equals.json'))).signed.identities[0].independenceGroup).toBe('joe=primary');
  });
});
