// Bind host role decisions to the existing signed effect history, without
// exposing receipt references or signing material through the decision socket.
import { readFile, writeFile } from 'node:fs/promises';
import { effectSession, openLedger } from '../effects/host.js';
import { recordIntent, reconcileEffect } from '../effects/ledger.js';
import { payloadDigest } from '../effects/identity.js';
import { fileDigestVerifier } from '../effects/verifiers/file.js';
import { createVerifierRegistry } from '../effects/verifiers/registry.js';
import { projectAiwgWritePath, resolveProjectAiwgDir } from '../config/project-artifacts.js';
import { ensurePrivateDirectory } from '../storage/protected-files.js';

export async function signWorkerRoleAudit(cwd: string, record: unknown): Promise<void> {
  const root = projectAiwgWritePath(cwd, 'effects', 'authorization');
  await ensurePrivateDirectory(root, 'Role receipt directory must be private');
  const bytes = JSON.stringify(record) + '\n', hash = payloadDigest(bytes);
  const file = projectAiwgWritePath(cwd, 'effects', 'authorization', `role-audit-${hash.slice(7)}.json`);
  try { await writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(file, 'utf8') !== bytes) throw error;
  }
  const ledger = openLedger(await effectSession(cwd, 'custom'));
  const intent = await recordIntent(ledger, { kind: 'file.digest', target: `file:${file}@${hash}`, payloadDigest: hash,
    context: { roleAuditDigest: hash } });
  const reconciled = await reconcileEffect(ledger, intent.effectId, {
    verifiers: createVerifierRegistry([fileDigestVerifier({ root: resolveProjectAiwgDir(cwd) })]),
  });
  if (reconciled.result.verification.result !== 'present') throw new Error('Role audit verification unavailable');
}
