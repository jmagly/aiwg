// Expected safe failures compare grant IDs and every protected ledger byte, and require the observed error code.
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { impl, passed, requireCase } from './qualification-api.mjs';
import { nativeCapture, grants } from './qualification-native.mjs';
import { hash, saveEvidence } from './qualification-evidence.mjs';
function snapshot(root) {
  const result = {};
  function walk(path, relative) {
    const st = lstatSync(path); requireCase(!st.isSymbolicLink(), 'PIV_PROTECTED_SYMLINK');
    if (st.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), relative + '/' + name);
    else result[relative] = hash(readFileSync(path));
  }
  walk(root, 'ledger'); return result;
}
export async function failureCase(ctx, id, code, instructions) {
  const { observeHardware } = await impl('effects/hardware-observation.js');
  const before = await grants(ctx), preimage = snapshot(before.ledger.paths().root);
  await ctx.confirm(instructions, id);
  const measured = await observeHardware(() => nativeCapture(ctx, id));
  ctx.measuredMaxMs = Math.max(ctx.measuredMaxMs ?? 0, measured.counts.maxOperationMs);
  const after = await grants(ctx), fresh = after.entries.filter(e => !before.entries.some(p => p.grant.grantId === e.grant.grantId));
  ctx.report.counts.nativeCaptures += fresh.length;
  const postimage = snapshot(after.ledger.paths().root);
  const counts = await ctx.counts(`Failure ${id}`);
  ctx.report.counts.pinPrompts += counts.pinPrompts; ctx.report.counts.touches += counts.touches;
  const counterEvidence = saveEvidence(ctx.staging, { id, nativePrompts: measured.value.prompts, ...counts, ...measured.counts });
  ctx.report.vectors.push({ name: `${id}-counters`, digest: counterEvidence.digest });
  ctx.report.protectedFiles.push({ id: `${id}-ledger-tree`, before: hash(JSON.stringify(preimage)), after: hash(JSON.stringify(postimage)) });
  // Record actual committed IDs even when the expected-failure guard fails.
  const result = { newGrants: fresh.length, committedGrantIds: fresh.map(e => e.grant.grantId) };
  const ok = measured.value.status === 'not-recorded' && measured.value.prompts === 1 && measured.counts.tokenSigns === 1 && measured.counts.failures.includes(code)
    && counts.pinPrompts === 1 && counts.touches === 0 && fresh.length === 0 && JSON.stringify(preimage) === JSON.stringify(postimage);
  if (!ok) return { ...result, status: 'failed', exitCode: 1, reason: 'PIV_EXPECTED_FAILURE_OR_ZERO_GRANTS_MISMATCH' };
  await ctx.confirm('Reconnect the disposable token if needed. Do not retry a PIN or repeat this case.', 'continue');
  return { ...passed(`${code}_ZERO_NEW_GRANTS_UNCHANGED_LEDGER`), ...result };
}
