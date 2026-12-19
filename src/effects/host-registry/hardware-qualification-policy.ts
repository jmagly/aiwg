// Optional operator exercises stay visible without impersonating a completed required case.
export const HARDWARE_OPTIONAL_REASONS: Readonly<Record<string, string>> = Object.freeze({
  'wrong-pin-once': 'OPERATOR_DID_NOT_OPT_IN', successor: 'SECOND_AUTHORIZED_IDENTITY_NOT_PRESENT',
  'historical-verification': 'SECOND_AUTHORIZED_IDENTITY_NOT_PRESENT', 'lost-quorum': 'SEPARATE_NEW_INSTALL_EXERCISE_DOCUMENTED',
});
export function hardwareCaseSatisfied(phase: { id: string; status: string; reason?: string; exitCode?: number | null }): boolean {
  return phase.status === 'passed' && (phase.exitCode === undefined || phase.exitCode === 0)
    || phase.status === 'not-run' && HARDWARE_OPTIONAL_REASONS[phase.id] !== undefined && phase.reason === HARDWARE_OPTIONAL_REASONS[phase.id];
}
