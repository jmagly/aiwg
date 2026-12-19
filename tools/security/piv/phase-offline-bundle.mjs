// Checkpoint and export the v3 grant, then use only copied public anchors in the pure offline verifier.
import { impl, passed, requireCase } from './qualification-api.mjs';
import { grants } from './qualification-native.mjs';
import { saveEvidence } from './qualification-evidence.mjs';
export async function offlineBundle(ctx) {
  const { ledger } = await grants(ctx);
  const { writeCheckpoint } = await impl('effects/checkpoint.js');
  const { exportAuthorizationBundle } = await impl('effects/authorization-bundle.js');
  const { verifyAuthorizationBundle } = await impl('effects/authorization-bundle-verifier.js');
  const { compileAccessRole } = await impl('roles/compile.js');
  await writeCheckpoint(ledger);
  const bundle = await exportAuthorizationBundle(ledger, { grant: ctx.grant.grantId });
  const policy = { approvalPolicy: 'strict-independent', workspace: ctx.options.workspace,
    roleResource: 'role:' + compileAccessRole(ctx.roleYaml).digest, assignment: ctx.assignment };
  const verified = verifyAuthorizationBundle(structuredClone(bundle), structuredClone(ctx.root), new Date().toISOString(), policy);
  requireCase(verified.exitCode === 0, 'PIV_OFFLINE_V3_VERIFICATION_FAILED');
  const evidence = saveEvidence(ctx.staging, bundle); ctx.report.digests.bundle = evidence.digest;
  ctx.bundle = bundle; ctx.bundlePolicy = policy;
  return passed('PUBLIC_ANCHOR_V3_BUNDLE_VERIFIED_OFFLINE');
}
