// Strict activation waits for the separate approval wire-format and verified-writer inventory owner.
export interface StrictApprovalFormatCapability {
  grantVersion: 3;
  recordVersion: 2;
  bundleVersion: 2;
}
export async function requireStrictApprovalFormats(): Promise<StrictApprovalFormatCapability> {
  throw new Error('not implemented in this part: reader formats are installed; strict activation still requires approval-proof issuance and verified writer inventory');
}
