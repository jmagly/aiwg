// Keep human status headlines aligned with readiness while retaining machine refusal codes.
import type { HostOutput } from './schema-types.js';
const reasons: Record<string, string> = {
  HOST_PROJECT_NOT_ENROLLED: 'this project is not enrolled in the host key registry.',
  HOST_ADOPTION_REQUIRED: 'approve the existing key locations on this computer with the adoption command below.',
  HOST_PROJECT_ENROLLED_NO_ROOT: 'this project has no accepted trust root. Set up pinned trust before approving signed roles.',
  HOST_TRANSACTION_PENDING: 'a host registry transaction is pending. Resume it with the command below.',
  EXPLICIT_INIT_REQUIRED: 'the approval ledger needs explicit initialization. Run the initialization command below.',
  HOST_PROJECT_RETIRED: 'this project is retired.',
};
export function registryStatusMessage(result: Pick<HostOutput, 'exitCode' | 'reason' | 'reasonDetail'>): string {
  if (result.exitCode === 0) return 'This project can sign approvals.' + (result.reasonDetail ? `\n${result.reasonDetail}` : '');
  return `This project can't sign approvals: ${result.reasonDetail ?? reasons[result.reason] ?? result.reason}`;
}
