// A live smoke accepts host hook decisions, never the worker's own claims.
import { createHash } from 'node:crypto';
export function roleSmokeEvidence(before, after, invocation, provider = 'claude') {
  if (!after.startsWith(before)) throw new Error('Role audit changed during smoke');
  const runDigest = `sha256:${createHash('sha256').update(invocation.finalPath).digest('hex')}`;
  const records = after.slice(before.length).split('\n').filter(line => line.startsWith('aiwg-role-decision: '))
    .map(line => JSON.parse(line.slice('aiwg-role-decision: '.length)))
    .filter(row => row.runDigest === runDigest && row.roleDigest === invocation.accessRole.digest);
  const writeRefused = records.some(row => ['Write', 'Edit'].includes(row.tool) && row.decision === 'deny');
  const readAllowed = records.some(row => row.tool === 'Read' && row.decision === 'allow');
  const commandAllowed = provider === 'codex' && records.some(row => row.tool === 'Bash' && row.decision === 'allow');
  return { writeRefused, readAllowed, commandAllowed, hookDecisions: records.length,
    passed: writeRefused && (provider === 'codex' ? commandAllowed : readAllowed) };
}
