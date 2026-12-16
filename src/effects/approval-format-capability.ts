// Strict activation waits for the separate approval wire-format and verified-writer inventory owner.
export interface StrictApprovalFormatCapability {
  grantVersion: 3;
  recordVersion: 2;
  bundleVersion: 2;
}
export async function requireStrictApprovalFormats(): Promise<StrictApprovalFormatCapability> {
  throw new Error('not implemented in this part: strict activation requires the grant-v3/record-v2/bundle-v2 readers, approval-proof signer and verified writer inventory');
}
