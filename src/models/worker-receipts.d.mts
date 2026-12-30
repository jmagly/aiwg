export function isVeniceModel(provider?: string, model?: string): boolean;
export function requiresWorkerReceipt(selected?: {
  permissions?: { receipts?: string }; usageLogRequired?: boolean; inferenceProvider?: string; model?: string;
}): boolean;
