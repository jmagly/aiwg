// Resume only the installed root authored by the recorded qualification run, with normal live trust verification.
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { impl, requireCase } from './qualification-api.mjs';
import { hash } from './qualification-evidence.mjs';
import { saveEvidence } from './qualification-evidence.mjs';
export function recordRootEvidence(ctx) {
  if (ctx.ownership) saveEvidence(ctx.ownership.directory, { directory: ctx.staging, rootDigest: ctx.report.digests.root });
}
export async function resumeRoot(ctx, exportedKey) {
  const { matchedProjectTrust } = await impl('effects/host-registry/live-trust.js');
  const { checkedFile, accountPaths } = await impl('effects/host-registry/files.mjs');
  const { root } = matchedProjectTrust(ctx.project), uid = accountPaths().account.uid;
  requireCase(ctx.ownership, 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  const { readdirSync } = await import('node:fs');
  let directory = ctx.ownership.directory;
  for (const name of readdirSync(directory).filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
    const bytes = checkedFile(join(ctx.ownership.directory, name), uid, 65536);
    requireCase(hash(bytes).slice(7) + '.json' === name, 'PIV_WORKSPACE_RECOVERY_REQUIRED');
    let link; try { link = JSON.parse(bytes); } catch { continue; }
    if (link.rootDigest === 'sha256:' + ctx.project.acceptedRoot.rootSha256) directory = link.directory;
  }
  const { checkedAncestors } = await impl('effects/host-registry/files.mjs');
  checkedAncestors(directory, uid);
  const read = name => checkedFile(join(directory, name), uid, 65536);
  const rootBytes = read('root.json'), body = read('root-body.bin');
  requireCase(hash(rootBytes).slice(7) === ctx.project.acceptedRoot.rootSha256
    && createPublicKey(read('root.pub')).export({ format: 'der', type: 'spki' }).equals(exportedKey.export({ format: 'der', type: 'spki' }))
    && root.signed.identities.some(i => i.id === ctx.principal && i.publicKey === ctx.provider.publicSpkiDer), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  await ctx.confirm(`Resume the qualification root created by ${ctx.ownership.directory}; fingerprint ${hash(rootBytes)}. Existing authority remains checked by the normal trust resolver.`, 'resume-qualification');
  ctx.root = root; ctx.rootBytes = rootBytes;
  ctx.report.digests.root = hash(rootBytes); ctx.report.digests.body = hash(body);
}
