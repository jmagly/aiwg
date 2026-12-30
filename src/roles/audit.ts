// Bind host role decisions to the existing signed effect history, without
// exposing receipt references or signing material through the decision socket.
import { auditOperationSignal, withAuditSigningOperation } from '../effects/key-source-operation.js';
import { effectSession, openLedger, signerProvider } from '../effects/host.js';
import { recordIntent, reconcileEffect } from '../effects/ledger.js';
import { payloadDigest } from '../effects/identity.js';
import { fileDigestVerifier } from '../effects/verifiers/file.js';
import { createVerifierRegistry } from '../effects/verifiers/registry.js';
import { projectAiwgWritePath, resolveProjectAiwgDir } from '../config/project-artifacts.js';
import { ensurePrivateDirectory, matchesPrivateFile, publishExclusive } from '../storage/protected-files.js';

export async function signWorkerRoleAudit(cwd: string, record: unknown): Promise<void> {
  const sign = async (signal: AbortSignal) => {
    const session = await effectSession(cwd, 'custom');
    await signerProvider(session).preflight?.();
    const ledger = openLedger(session);
    const root = projectAiwgWritePath(cwd, 'effects', 'authorization');
    await ensurePrivateDirectory(root, 'Role receipt directory must be private');
    const bytes = JSON.stringify(record) + '\n', hash = payloadDigest(bytes);
    const file = projectAiwgWritePath(cwd, 'effects', 'authorization', `role-audit-${hash.slice(7)}.json`);
    signal.throwIfAborted();
    if (!await publishExclusive(root, file, bytes, 'role-audit', signal) && !await matchesPrivateFile(file, bytes)) {
      throw new Error('Role audit receipt identity conflict');
    }
    signal.throwIfAborted();
    const intent = await recordIntent(ledger, { kind: 'file.digest', target: `file:${file}@${hash}`, payloadDigest: hash,
      context: { roleAuditDigest: hash } });
    let reconciled;
    try { reconciled = await reconcileEffect(ledger, intent.effectId, {
      verifiers: createVerifierRegistry([fileDigestVerifier({ root: resolveProjectAiwgDir(cwd) })]),
    });
    } catch { throw new Error(`Role audit failed after saving intent ${intent.effectId}; the tool is blocked.`); }
    if (reconciled.result.verification.result !== 'present') throw new Error('Role audit verification unavailable');
  };
  const signal = auditOperationSignal();
  return signal ? sign(signal) : withAuditSigningOperation(sign);
}
