// Seed an exact expired accepted pair and a separately signed N+1 candidate without private host I/O.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootstrapTrustRoot, canonicalJson, channelStateKey, sha256 } from '../../../src/security/artifact-trust.js';
import { legacyTrust } from './authorization-trust-legacy.js';
import type { AuthoringFixture } from './authorization-trust-authoring.js';

export function repinFixture(h: AuthoringFixture, revocation = false) {
  const f = legacyTrust('ed25519');
  f.root.signed.expiresAt = '2026-12-01T00:00:00Z'; f.root.signed.delegations[0].expiresAt = f.root.signed.expiresAt;
  if (revocation) f.root.signed.revocations = [{ identityId: 'operator@example.test', effectiveAt: '2026-11-01T00:00:00Z', reason: 'fixture compromise',
    scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['*'] } }];
  const previous = f.signBody(f.root), state = bootstrapTrustRoot(previous, sha256(previous), '2026-11-30T00:00:00Z').state;
  state.channels[channelStateKey('example/repo', 'stable')] = { namespace: 'example/repo', channel: 'stable', sequence: 4, version: 'four', artifactSha256: 'a'.repeat(64), verifiedAt: state.trustedTime };
  const stateBytes = Buffer.from(canonicalJson(state) + '\n');
  writeFileSync(h.file('previous.json'), previous, { mode: 0o600 });
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), previous, { mode: 0o600 });
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), stateBytes, { mode: 0o600 });
  for (const [bytes, kind] of [[previous, 'roots'], [stateBytes, 'states']] as const) {
    mkdirSync(join(h.security, kind), { recursive: true, mode: 0o700 });
    writeFileSync(join(h.security, kind, `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  }
  h.registry.projects[0].acceptedRoot = { rootSha256: sha256(previous), version: 1 };
  h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(stateBytes)}`; h.save();
  f.root.signed.version++; f.root.signed.issuedAt = '2026-12-16T00:00:00Z';
  f.root.signed.expiresAt = '2099-01-01T00:00:00Z'; f.root.signed.delegations[0].expiresAt = f.root.signed.expiresAt;
  const next = f.signBody(f.root); writeFileSync(h.file('next.json'), next, { mode: 0o600 });
  const args = ['trust', 'repin', '--previous-root', h.file('previous.json'), '--root', h.file('next.json'), '--workspace', h.workspace,
    '--fingerprint', sha256(next), '--pin-source', 'same-computer', '--ack-same-computer', '--interactive'];
  return { ...f, previous, stateBytes, state, next, args };
}
