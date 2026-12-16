// Every config owner must pass the captured-byte policy gate before publishing a candidate.
import type { AiwgConfig } from './aiwg-config.js';
import { writeCapturedPolicyConfig } from './host-policy-write.js';
export async function gateCapturedConfigWrite(project: string, candidate: AiwgConfig): Promise<void> {
  // Without preview/authorization options the owner returns null or refuses; it never publishes.
  await writeCapturedPolicyConfig(project, candidate, {}, '*');
}
