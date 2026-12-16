// Inspect configured signing keys, ledger alignment and approval trust without writing or signing.
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type SecretStore } from '../auth/credential-store.js';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { EffectLedgerError, usageError } from './errors.js';
import { describeKeyProvider, effectSession, keyProvider, keyStore, openLedger, type Session } from './host.js';
import { activeKey, keyValidAt } from './keyring.js';
import { LedgerSigningKey, keyStoreError, parseLedgerPrivateKey } from './keys.js';
import { readLedgerKeyring } from './ledger.js';
import { registryStatus } from './host-registry/status.js';
import { approvalKeyTrust, trustText, type KeyTrustStatus } from './key-status-trust.js';
import { EFFECT_SUBSYSTEMS, type EffectSubsystem } from './types.js';

interface KeyProbe {
  status: 'ready' | 'missing' | "can't read";
  fingerprint?: string;
  cause?: string;
  present: boolean;
}

interface KeyStatus extends Omit<KeyProbe, 'status'> {
  subsystem: EffectSubsystem;
  name: string;
  usedFor: string;
  keyProvider: Record<string, string>;
  status: KeyProbe['status'] | 'not the active key' | 'rotation not finished';
  activeFingerprint?: string;
  matchesActiveKey: boolean | null;
  rotation: { staged: boolean; fingerprint?: string; cause?: string; finishCommand?: string };
  trust?: KeyTrustStatus;
  ledgerExists: boolean;
}

async function probe(session: Session, role: 'current' | 'next'): Promise<KeyProbe> {
  let store: SecretStore | null;
  try { store = keyStore(session, role); }
  catch { return { status: "can't read", present: false, cause: 'The key provider is not configured correctly; check effects.keyProvider in aiwg.config.' }; }
  if (!store) {
    if (role === 'next') return { status: 'missing', present: false };
    try { return { status: 'ready', present: true, fingerprint: (await keyProvider(session).load()).keyid }; }
    catch { return { status: "can't read", present: false, cause: 'The test signing key is unavailable or malformed.' }; }
  }
  let secret: string | null;
  try { secret = await store.loadSecret(); }
  catch (error) {
    const message = keyStoreError(store, 'read', error).message;
    return { status: "can't read", present: false, cause: store.metadata.provider === 'file' ? message
      : `${message}; the system keychain couldn't be opened. Unlock it and try again (it may ask to be unlocked).` };
  }
  if (!secret) return { status: 'missing', present: false };
  try { return { status: 'ready', present: true, fingerprint: new LedgerSigningKey(parseLedgerPrivateKey(secret)).keyid }; }
  catch { return { status: "can't read", present: true, cause: 'The stored key is not a valid Ed25519 private key; restore the correct key.' }; }
}

async function inspect(session: Session): Promise<KeyStatus> {
  const subsystem = session.scope.subsystem;
  const provider = describeKeyProvider(session);
  if (provider.type === 'file') provider.path = resolve(session.projectDir, session.config.keyProvider!.path!);
  const current = await probe(session, 'current');
  const next = await probe(session, 'next');
  const entry: KeyStatus = {
    ...current, subsystem, name: subsystem === 'custom' ? 'Approval key' : subsystem === 'delivery' ? 'Worker check key' : 'Ledger key',
    usedFor: subsystem === 'custom' ? 'signs approvals' : subsystem === 'delivery' ? 'signs worker checks' : `signs ${subsystem} ledger records`,
    keyProvider: provider, matchesActiveKey: null, ledgerExists: false,
    rotation: { staged: next.present, ...(next.fingerprint ? { fingerprint: next.fingerprint } : {}), ...(next.cause ? { cause: next.cause } : {}) },
  };
  try {
    const ledger = openLedger(session);
    try { await access(ledger.paths().root); entry.ledgerExists = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const ring = await readLedgerKeyring(ledger);
    if (ring) {
      const active = activeKey(ring);
      entry.activeFingerprint = active.keyid;
      entry.matchesActiveKey = current.fingerprint ? active.keyid === current.fingerprint : null;
      if (current.status === 'ready' && (!entry.matchesActiveKey || !keyValidAt(active, new Date(session.deps.clock?.() ?? Date.now()).toISOString()))) {
        entry.status = 'not the active key';
      }
    }
  } catch (error) {
    if (error instanceof EffectLedgerError && error.code === 'artifact-root-unavailable') throw error;
    entry.status = "can't read";
    entry.cause = 'The ledger keyring is unreadable or invalid; restore the verified keyring.';
  }
  if (current.status === 'ready' && entry.status !== "can't read" && next.status === "can't read") {
    entry.status = "can't read";
    entry.cause = `The staged rotation key cannot be read. ${next.cause}`;
  } else if (next.fingerprint && current.status === 'ready'
    && (entry.status === 'ready' || entry.activeFingerprint === next.fingerprint)) {
    entry.status = 'rotation not finished';
    entry.rotation.finishCommand = `aiwg effect keys rotate --subsystem ${subsystem}`;
  }
  return entry;
}

function location(entry: KeyStatus): string {
  const provider = entry.keyProvider;
  if (provider.type === 'file') return `file ${provider.path}`;
  if (provider.type === 'credential-store') return `system keychain (service ${provider.service}, account ${provider.account})`;
  return `${provider.type}${provider.account ? ` (account ${provider.account})` : ''}`;
}

function summary(approval: KeyStatus, worker: KeyStatus | undefined, repo?: string): string {
  const init = 'aiwg effect keys init --subsystem custom';
  if (approval.status === 'missing') return worker?.status === 'ready'
    ? `Worker checks are ready, but approvals aren't: they use a separate key. Create it with: ${init}`
    : `This project can't sign approvals yet: it has no approval key. Create one with: ${init}`;
  if (approval.status === "can't read") {
    const place = approval.keyProvider.type === 'file' ? `key file at ${approval.keyProvider.path}` : `key in ${location(approval)}`;
    return `This project can't sign approvals: AIWG can't read the ${place}. ${approval.cause}`;
  }
  if (approval.status === 'rotation not finished') return `This project can't sign approvals: approval key rotation is not finished. Finish it with: ${approval.rotation.finishCommand}`;
  if (approval.status === 'not the active key') return "This project can't sign approvals: the stored approval key is not the active key. Restore the active key or finish its rotation.";
  const trust = approval.trust!;
  if (trust.status === 'trusted') return `This project can sign approvals${repo ? ` for ${repo}` : ''}.`;
  if (trust.status === 'revoked') return `This key was revoked on ${trust.revokedAt} and can't approve anything new${repo ? ` for ${repo}` : ''}.\nRotate it with: aiwg effect keys rotate --subsystem custom, then authorize the replacement key in the trust file.`;
  if (trust.status === 'not trusted') return `The approval key works, but this project's trust file doesn't allow it to approve anything${repo ? ` for ${repo}` : ''}.`;
  if (trust.reason === 'no trust file set up yet' || trust.reason === 'no pinned trust state set up yet') {
    return "The approval key works, but this project hasn't set up which keys to trust, so signed roles won't work yet.";
  }
  return `The approval key works, but its approval authority is unknown: ${trust.reason}. Restore current pinned trust before approving roles.`;
}

export async function runKeyStatus(session: Session, subsystem?: EffectSubsystem, verbose = false, repo?: string): Promise<{ output: { exitCode: number } & Record<string, unknown>; text: string }> {
  if (repo !== undefined && !/^[^/\s*?\[\]{}\\]+\/[^/\s*?\[\]{}\\]+$/.test(repo)) {
    throw usageError('--repo must be owner/name', 'invalid-repo');
  }
  if (!session.deps.keyStore) {
    const result = await registryStatus(session.projectDir);
    return { output: { ...result }, text: `${result.reasonDetail ?? result.reason}\n${result.diagnostic}` };
  }
  const entries: KeyStatus[] = [];
  // Always check approvals; delivery is needed to distinguish a worker-only setup.
  for (const name of ['custom', ...EFFECT_SUBSYSTEMS.filter(name => name !== 'custom')] as EffectSubsystem[]) {
    if (subsystem && name !== 'custom' && name !== 'delivery' && name !== subsystem) continue;
    if (!subsystem && name !== 'custom' && name !== 'delivery') {
      try { await access(projectAiwgPath(session.projectDir, 'effects', name)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; }
    }
    entries.push(await inspect(await effectSession(session.projectDir, name, session.deps)));
  }
  const approval = entries[0];
  approval.trust = await approvalKeyTrust(session, approval.fingerprint, new Date(session.deps.clock?.() ?? Date.now()).toISOString(), repo);
  const message = summary(approval, entries.find(entry => entry.subsystem === 'delivery'), repo);
  const exitCode = approval.status === 'ready' && approval.trust.status === 'trusted' ? 0 : 1;
  const shown = entries.filter(entry => entry.subsystem === 'custom' || (subsystem ? entry.subsystem === subsystem
    : entry.ledgerExists || entry.present || entry.rotation.staged));
  const short = (fingerprint: string) => verbose ? fingerprint : `${fingerprint.slice(0, 12)}…${fingerprint.slice(-4)}`;
  const text = [message, 'No independent check.', ...shown.map(entry => [
    '', `${entry.name} (${entry.subsystem})`, `  Stored in:   ${location(entry)}`,
    `  Status:      ${entry.status}${entry.status === "can't read" ? `: ${entry.cause}` : ''}`,
    ...(entry.rotation.finishCommand ? [`  Finish it with: ${entry.rotation.finishCommand}`] : []),
    ...(entry.fingerprint ? [`  Fingerprint: ${short(entry.fingerprint)}`] : []),
    ...(entry.activeFingerprint ? [`  Active key:  ${short(entry.activeFingerprint)}`, `  Matches:     ${entry.matchesActiveKey === null ? 'unknown' : entry.matchesActiveKey ? 'yes' : 'no'}`] : []),
    ...(entry.trust ? [`  Trusted:     ${trustText(entry.trust)}`] : []),
    `  Used for:    ${entry.usedFor}`,
  ].join('\n'))].join('\n');
  return { output: { schema: 'aiwg.effect.keys.status.v1', action: 'status', independentCheck: false, diagnostic: 'No independent check.', ...(repo ? { repo } : {}), exitCode, canSignApprovals: exitCode === 0, summary: message, keys: shown }, text };
}
