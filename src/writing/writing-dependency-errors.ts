// Translate known dependency checks at the writing CLI boundary; never render their payloads.
import { reportValidationError } from './writing-report-errors.js';
import { WritingValidationError, writingFailure, writingStep } from './writing-errors.js';

const checks: Array<[RegExp, string, string]> = [
  [/^Invalid output mode profile at /, 'invalid-mode-profile', 'outputModes.profile'],
  [/^Duplicate output mode /, 'duplicate-mode-id', 'outputModes'],
  [/^Invalid output mode state at /, 'invalid-mode-state', 'outputModes.state'],
  [/^Invalid (project|session|invocation) output mode selection:/, 'invalid-mode-selection', 'outputModes.selection'],
  [/^Unknown output mode /, 'unknown-mode-id', 'outputModes.selection'],
  [/^Output modes .* conflict\./, 'mode-conflict', 'outputModes.selection'],
  [/^Output modes .* share kind /, 'mode-kind-conflict', 'outputModes.selection'],
  [/^Voice modes .* require an explicit /, 'voice-merge-required', 'outputModes.selection'],
  [/^Output mode .* requires /, 'mode-requirement-missing', 'outputModes.selection'],
  [/^Invalid writer profile ID$/, 'invalid-profile-id', 'profile.id'],
  [/^Writer profile must be a regular file$/, 'profile-regular-file-required', 'profile'],
  [/^Writer profile ID mismatch$/, 'profile-id-mismatch', 'profile.id'],
  [/^Writing receipt contains a known secret or credential field$/, 'sensitive-receipt', 'receipt'],
  [/^Writing receipt already exists with different content$/, 'receipt-conflict', 'receipt'],
  [/^Configured external AIWG artifact root is unavailable/, 'artifact-root-unavailable', 'artifactRoot'],
  [/^Invalid \.aiwg\/aiwg.config:/, 'invalid-project-config', 'projectConfig'],
  [/^sessions\.codex_roots must /, 'invalid-session-roots', 'projectConfig.sessions.codex_roots'],
  [/^sessions\.discovery_manifests must /, 'invalid-discovery-manifests', 'projectConfig.sessions.discovery_manifests'],
  [/^sessions\.import/, 'invalid-session-import', 'projectConfig.sessions.import'],
  [/^authorization\.hitl: invalid bounded policy /, 'invalid-hitl-policy', 'projectConfig.authorization.hitl'],
  [/^Invalid (user|project) model config /, 'invalid-model-config', 'projectConfig.parallelism'],
  [/^Failed to load AIWG default config:/, 'model-defaults-unavailable', 'projectConfig.parallelism'],
  [/^Missing role guidance or explicit initial effort for role /, 'worker-role-effort-required', 'projectConfig.parallelism'],
  [/^OG_[A-Z_]+[: ]/, 'invalid-worker-policy', 'projectConfig.parallelism'],
  [/^Provider .* not found for inheritance$/, 'missing-provider-parent', 'projectConfig.models.providers'],
  [/^Worker dispatch is closed for project /, 'worker-recovery-required', 'projectConfig.parallelism'],
  [/^parallelism[.:]/, 'invalid-parallelism', 'projectConfig.parallelism'],
];

export async function writingDependency<T>(field: string, action: () => T | Promise<T>): Promise<T> {
  return writingStep(field, async () => {
    try { return await action(); }
    catch (error) {
      if (error instanceof WritingValidationError) throw error;
      if (error instanceof Error) {
        const report = reportValidationError(error, field);
        if (report) throw report;
        const match = checks.find(([pattern]) => pattern.test(error.message));
        if (match) throw writingFailure(match[1], match[2], 'Validation failed; review the named field.');
        if (error.name === 'YAMLParseError') throw writingFailure('invalid-yaml', field, 'Invalid YAML.');
      }
      throw error;
    }
  });
}
