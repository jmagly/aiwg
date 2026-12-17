// Repin exercises accepted preimages, terminal consent, forward-only replacement and durable recovery.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { repinFixture } from '../../fixtures/effects/authorization-trust-repin.js';
import { installAcceptedTrust, prepareTrustInstall } from '../../../src/security/trust-paired-installer.js';
import { recheckTrustRepin } from '../../../src/security/trust-repin.js';
import { canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { recheckRecoveryCandidates } from '../../../src/effects/host-registry/recovery-validation.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { terminalOS } from '../../../src/effects/host-registry/terminal.js';
import { resumeHostOperation } from '../../../src/effects/host-registry/recovery.js';
import type { HostJournal } from '../../../src/effects/host-registry/schema-types.js';

let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const consent = { confirm: vi.fn(async () => {}) };
const request = (args: string[]) => ({ operation: 'repin' as const, workspace: h.workspace, args, interaction: consent });
async function refuses(args: string[], reason: string) {
  const before = treeBytes(h.home); consent.confirm.mockClear();
  const result = await installAcceptedTrust(request(args));
  expect(result.exitCode, JSON.stringify(result)).not.toBe(0); expect(result.reason).toBe(reason);
  expect(consent.confirm).not.toHaveBeenCalled(); expect(treeBytes(h.home)).toEqual(before);
}

it.each(['version', 'issued-at', 'trusted-time', 'candidate-time', 'fingerprint', 'previous', 'accepted-state', 'grant-required', 'possession', 'not-expired'] as const)(
  'refuses %s without consent or publication', async kind => {
    const f = repinFixture(h), args = [...f.args];
    if (kind === 'version') f.root.signed.version = 1;
    if (kind === 'issued-at') f.root.signed.issuedAt = '2026-01-01T00:00:00Z';
    if (kind === 'candidate-time') { f.root.signed.issuedAt = '2026-12-02T00:00:00Z'; f.root.signed.expiresAt = '2026-12-03T00:00:00Z'; f.root.signed.delegations[0].expiresAt = f.root.signed.expiresAt; }
    if (kind === 'possession') f.root.signed.root.keyIds.push('operator@example.test');
    if (['version', 'issued-at', 'candidate-time', 'possession'].includes(kind)) {
      const bytes = f.signBody(f.root); writeFileSync(h.file('next.json'), bytes); args[args.indexOf('--fingerprint') + 1] = sha256(bytes);
    }
    if (kind === 'trusted-time') {
      const state = { ...f.state, trustedTime: '2098-01-01T00:00:00Z' }, bytes = Buffer.from(canonicalJson(state));
      writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), bytes, { mode: 0o600 });
      h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(bytes)}`; h.save();
    }
    if (kind === 'fingerprint') args[args.indexOf('--fingerprint') + 1] = '0'.repeat(64);
    if (kind === 'previous') writeFileSync(h.file('previous.json'), f.next);
    if (kind === 'accepted-state') { h.registry.projects[0].acceptedStateDigest = `sha256:${'0'.repeat(64)}`; h.save(); }
    if (kind === 'grant-required') { h.registry.projects[0].adminPolicy = 'grant-required'; h.save(); }
    if (kind === 'not-expired') {
      const root = JSON.parse(f.previous.toString()); root.signed.expiresAt = '2099-01-01T00:00:00Z';
      const bytes = f.signBody(root), state = Buffer.from(canonicalJson({ ...f.state, rootSha256: sha256(bytes) }));
      writeFileSync(h.file('previous.json'), bytes); writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), bytes);
      writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), state);
      h.registry.projects[0].acceptedRoot!.rootSha256 = sha256(bytes); h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(state)}`; h.save();
    }
    const reasons = { version: 'REPIN_REQUIRES_FORWARD_VERSION_AND_TIME', 'issued-at': 'REPIN_REQUIRES_FORWARD_VERSION_AND_TIME', 'trusted-time': 'TRUSTED_TIME_ROLLBACK',
      'candidate-time': 'HOST_ROOT_EXPIRED', fingerprint: 'ROOT_FINGERPRINT_MISMATCH', previous: 'HOST_ROOT_MISMATCH', 'accepted-state': 'HOST_ROOT_MISMATCH',
      'grant-required': 'EXPIRED_ROOT_REPIN_AUTHORITY_UNAVAILABLE', possession: 'ROOT_MEMBER_POSSESSION_REQUIRED', 'not-expired': 'REPIN_REQUIRES_EXPIRED_ROOT' };
    await refuses(args, reasons[kind]);
  });

it.each(['pin-source', 'ack-same-computer', 'interactive'])('requires explicit %s', async flag => {
  const f = repinFixture(h), args = f.args.filter((value, index, all) => value !== `--${flag}` && (flag !== 'pin-source' || all[index - 1] !== '--pin-source'));
  await refuses(args, flag === 'pin-source' ? 'TRUST_INSTALL_REFUSED' : flag === 'interactive' ? 'FOREGROUND_TERMINAL_REQUIRED' : 'PIN_SOURCE_ACKNOWLEDGEMENT_REQUIRED');
});

it('CLI refuses without a foreground terminal and preserves the accepted pair', async () => {
  const f = repinFixture(h), before = treeBytes(h.home);
  vi.spyOn(terminalOS, 'open').mockImplementation(() => { throw new Error('no tty'); });
  const response = await h.text(f.args);
  expect(response.exitCode).toBe(2); expect(response.message).toContain('FOREGROUND_TERMINAL_REQUIRED'); expect(treeBytes(h.home)).toEqual(before);
});

it('keeps a frozen preview usable only through fresh terminal consent', async () => {
  const f = repinFixture(h), dry = await installAcceptedTrust(request([...f.args, '--dry-run']));
  expect(dry.exitCode, JSON.stringify(dry)).toBe(0); expect(dry.operation).toBe('repin'); expect(dry.localAuthority).toBe(false);
  consent.confirm.mockClear();
  const result = await installAcceptedTrust(request(['trust', 'repin', '--workspace', h.workspace, '--authorize', dry.planDigest!]));
  expect(result.exitCode, JSON.stringify(result)).toBe(0); expect(consent.confirm).toHaveBeenCalledOnce();
  expect((await readRegistry()).registry.projects[0].acceptedRoot!.version).toBe(2);
});

it('lists exact dropped revocations and binds acknowledgement to both preimages, pin and candidate', async () => {
  const f = repinFixture(h, true); f.root.signed.revocations = [];
  const next = f.signBody(f.root); writeFileSync(h.file('next.json'), next); f.args[f.args.indexOf('--fingerprint') + 1] = sha256(next);
  await refuses(f.args, 'DROPPED_REVOCATIONS_ACKNOWLEDGEMENT_REQUIRED');
  const prepared = await prepareTrustInstall(request([...f.args, '--dry-run']));
  expect(prepared.plan.repin!.droppedRevocations[0]).toContain('fixture compromise');
  const ack = prepared.plan.repin!.requiredAcknowledgement!;
  await refuses([...f.args, '--ack-dropped-revocations', `sha256:${'0'.repeat(64)}`], 'DROPPED_REVOCATIONS_ACKNOWLEDGEMENT_REQUIRED');
  f.root.signed.policy.requireMaterialDigests = !f.root.signed.policy.requireMaterialDigests;
  const changed = f.signBody(f.root); writeFileSync(h.file('next.json'), changed);
  const changedArgs = [...f.args]; changedArgs[changedArgs.indexOf('--fingerprint') + 1] = sha256(changed);
  await refuses([...changedArgs, '--ack-dropped-revocations', ack], 'DROPPED_REVOCATIONS_ACKNOWLEDGEMENT_REQUIRED');
  writeFileSync(h.file('next.json'), next);
  const result = await installAcceptedTrust(request([...f.args, '--ack-dropped-revocations', ack]));
  expect(result.exitCode, JSON.stringify(result)).toBe(0); expect(consent.confirm.mock.calls[0][0]).toContain('fixture compromise');
});

it('refuses worker mutation before prompting or creating any file', async () => {
  const f = repinFixture(h), before = treeBytes(h.home);
  vi.stubEnv('AIWG_ROLE_BOUNDARY', '');
  const response = await h.text([...f.args, '--json']);
  expect(response.exitCode).not.toBe(0); expect(response.message).toContain('ROLE_BOUNDARY_HOST_AUTHORITY_UNAVAILABLE');
  expect(treeBytes(h.home)).toEqual(before);
});

it('rechecks frozen candidates and retains the original journal through a precommit crash', async () => {
  const f = repinFixture(h), before = await readRegistry();
  const prepared = await prepareTrustInstall(request(f.args));
  prepared.plan.repin!.pinSource = 'checked-elsewhere';
  await expect(recheckTrustRepin(prepared)).rejects.toThrow('PIN_SOURCE_ACKNOWLEDGEMENT_REQUIRED');
  const rename = runtime.fs.renameSync, journalPath = join(h.security, 'transaction.json');
  vi.spyOn(runtime.fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to).endsWith('/artifact-trust-state.json')) throw new Error('synthetic crash');
    return rename(from, to);
  });
  const stopped = await installAcceptedTrust(request(f.args)); expect(stopped.exitCode).not.toBe(0); vi.restoreAllMocks();
  const journal: HostJournal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const after = JSON.parse(readFileSync(join(h.security, 'transactions', journal.id, 'registry-after.json'), 'utf8'));
  await recheckRecoveryCandidates(journal, before.registry, after);
  const result = await resumeHostOperation(parseRegistryArgs(['--retry', '--transaction-id', journal.id, '--interactive']), consent);
  expect(result.exitCode, JSON.stringify(result)).toBe(0); expect(result.attemptId).toBe(journal.plan.attemptId);
  expect((await readRegistry()).registry.projects[0].acceptedRoot!.version).toBe(2);
});
