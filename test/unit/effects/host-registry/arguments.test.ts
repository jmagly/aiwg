import { execFileSync } from 'node:child_process';
// Revision-4 command vectors exercise closed headless grammar; they do not assert production authority.
import { describe, expect, it } from 'vitest';
import { parseRegistryArgs, required, absolute, shellCommand } from '../../../../src/effects/host-registry/arguments.js';
const digest = `sha256:${'a'.repeat(64)}`;
const groups = ['--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', '/opt/fixture-keys/routine', '--expected-keyid', digest];
const firstAdopt = ['--workspace', '/srv/fixture', '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', digest, '--expected-registry-digest', 'absent', '--trust', 'existing',
  '--trust-root', '/srv/fixture/.aiwg/security/artifact-trust-root.json', '--trust-state', '/srv/fixture/.aiwg/security/artifact-trust-state.json', '--expected-root-sha256', 'b'.repeat(64), '--expected-root-version', '4'];
describe('8.3 closed command vectors', () => {
  it('accepts the all-group first-adopt appendix vector without an implied date or positional input', () => {
    const parsed = parseRegistryArgs([...firstAdopt, ...groups, '--prepare-admin-plan', '/opt/public/first-adopt-renewal.json', '--interactive']);
    expect(parsed.groups.map(group => group.subsystem)).toEqual(['review', 'job', 'delivery', 'custom']);
    expect(required(parsed, 'prepare-admin-plan')).toBe('/opt/public/first-adopt-renewal.json');
  });
  it('accepts the state-only repair appendix and keeps it distinct from archival', () => {
    const parsed = parseRegistryArgs([...firstAdopt, ...groups, '--repair-state', '--expected-state-file-digest', digest, '--interactive']);
    expect(required(parsed, 'trust')).toBe('existing'); expect(parsed.flags.get('repair-state')).toBe(true);
  });
  it('accepts a dead consumer by protected ID without a project path', () => {
    const parsed = parseRegistryArgs(['--project-id', 'deleted-sibling', '--expected-record-digest', digest, '--expected-registry-digest', digest, '--reason', 'deleted worktree; end its local authority', '--interactive']);
    expect(required(parsed, 'project-id')).toBe('deleted-sibling'); expect(parsed.flags.has('workspace')).toBe(false);
  });
  it('retains equal values and independent native coordinates across all four explicit groups', () => {
    const args = ['--workspace', '/srv/docs', '--tenant', 'docs', '--project', 'docs'];
    for (const subsystem of ['review', 'job', 'delivery', 'custom']) args.push('--subsystem', subsystem, '--id', `legacy-${subsystem}`, '--kind', 'keychain', '--service', 'effects.aiwg.io', '--account', `ledger/docs/docs/${subsystem}`, '--expected-keyid', digest);
    expect(parseRegistryArgs(args).groups.map(group => group.flags.get('account'))).toEqual(['review', 'job', 'delivery', 'custom'].map(s => `ledger/docs/docs/${s}`));
  });
  it.each([
    ['--workspace'], ['--workspace', '/a', '--workspace', '/b'], ['--yes'], ['--force'], ['--kind', 'file'], ['--subsystem', 'unknown'],
    ['--subsystem', 'custom', '--id', 'a', '--id', 'b'], ['--subsystem', 'review', '--subsystem', 'review'], ['--workspace', '/a', 'operand'], ['--interactive', '--authorize', digest],
  ])('rejects incomplete, positional or ambiguous input %j', (...args) => expect(() => parseRegistryArgs(args)).toThrow());
  it('quotes shell metacharacters as literal argv values', () => {
    expect(shellCommand(['aiwg', 'a b', "operator's", '$(touch x);'])).toBe("aiwg 'a b' 'operator'\\''s' '$(touch x);'");
    expect(() => absolute(parseRegistryArgs(['--workspace', 'relative']), 'workspace')).toThrow('absolute');
  });
});

it('round-trips printed POSIX shell words, including empty strings and metacharacters', () => {
  const argv = ['aiwg', 'effect', 'keys', 'adopt', '--workspace', '/a path/with spaces', "operator's", '$HOME', '', 'a b', '_@%+=:,./-'];
  const command = shellCommand(argv);
  expect(command).toContain("aiwg effect keys adopt --workspace '/a path/with spaces'");
  const output = execFileSync('sh', ['-c', `sh -c 'printf "%s\\n" "$@"' _ ${command}`], { encoding: 'utf8', timeout: 10_000 });
  expect(output.split('\n').slice(0, -1)).toEqual(argv);
});
