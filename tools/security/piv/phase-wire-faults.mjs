// Software-only negative vectors reject altered proofs, wrong keys and malformed wire without issuing grants.
import { impl, passed, requireCase } from './qualification-api.mjs';
import { grants } from './qualification-native.mjs';
export async function wireFaults(ctx) {
  const { verifyAuthorizationBundle } = await impl('effects/authorization-bundle-verifier.js');
  const { parseSignerLine } = await impl('effects/process-signer-wire.js');
  const before = await grants(ctx);
  const altered = structuredClone(ctx.bundle); altered.inclusion.segments[0].lines[0].recordHash = `sha256:${'0'.repeat(64)}`;
  requireCase(verifyAuthorizationBundle(altered, ctx.root, new Date().toISOString(), ctx.bundlePolicy).exitCode !== 0, 'PIV_WRONG_BYTES_ACCEPTED');
  const wrong = structuredClone(ctx.root); wrong.signed.identities = wrong.signed.identities.filter(i => i.id !== ctx.principal);
  requireCase(verifyAuthorizationBundle(ctx.bundle, wrong, new Date().toISOString(), ctx.bundlePolicy).exitCode !== 0, 'PIV_WRONG_KEY_ACCEPTED');
  let refused = false; try { parseSignerLine(Buffer.from('{"v":1,"v":1}')); } catch { refused = true; }
  requireCase(refused, 'PIV_MALFORMED_WIRE_ACCEPTED');
  requireCase((await grants(ctx)).entries.length === before.entries.length, 'PIV_FAULT_GRANT_CREATED');
  return { ...passed('SOFTWARE_FAULT_VECTORS_ONLY_ZERO_NEW_GRANTS'), newGrants: 0, committedGrantIds: [] };
}
