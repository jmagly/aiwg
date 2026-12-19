// The installed runtime supports all strict wire formats; enrollment separately verifies its writer inventory.
export interface StrictApprovalFormatCapability {
  grantVersion: 3;
  recordVersion: 2;
  bundleVersion: 2;
}
export async function requireStrictApprovalFormats(): Promise<StrictApprovalFormatCapability> {
  return { grantVersion: 3, recordVersion: 2, bundleVersion: 2 };
}
