// Public diagnostic v2 adapter and closed readers, independent of verifier-internal nextState.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { findPackageRoot } from '../cli/find-package-root.js';
import type { ArtifactVerificationResult } from './artifact-verifier.js';

export type VerificationMode = 'public-read-only' | 'host-accepted';
export type ArtifactResultV2 = Omit<ArtifactVerificationResult, 'schemaVersion' | 'nextState'> & {
  schemaVersion: 'aiwg.verify.result.v2'; independentCheck: false; diagnostic: 'No independent check.';
  localAuthority: false; verificationMode: VerificationMode;
};
export type ReadableArtifactResult = ArtifactResultV2 | Omit<ArtifactVerificationResult, 'nextState'>;
export function publicArtifactResult(result: ArtifactVerificationResult, verificationMode: VerificationMode,
  allowPolicyExempt = false): ArtifactResultV2 {
  const { nextState: _nextState, schemaVersion: _schemaVersion, ...facts } = result;
  return { ...facts, schemaVersion: 'aiwg.verify.result.v2', independentCheck: false,
    diagnostic: 'No independent check.', localAuthority: false, verificationMode,
    exitCode: result.status === 'policy-exempt' && allowPolicyExempt ? 0 : result.exitCode };
}
let validators: Map<string, ReturnType<Ajv2020['compile']>> | undefined;
export function readArtifactResult(value: unknown): ReadableArtifactResult {
  if (!validators) {
    const root = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
    if (!root) throw new Error('Artifact result schema unavailable');
    const ajv = new Ajv2020({ strict: true }); addFormats(ajv);
    ajv.addSchema(JSON.parse(readFileSync(join(root, 'schemas/security/aiwg-artifact-trust-state.v1.schema.json'), 'utf8')));
    validators = new Map([1, 2].map(version => {
      const schema = JSON.parse(readFileSync(join(root, `schemas/security/aiwg-artifact-verification-result.v${version}.schema.json`), 'utf8'));
      return [`aiwg.verify.result.v${version}`, ajv.compile(schema)];
    }));
  }
  const version = (value as { schemaVersion?: string } | null)?.schemaVersion;
  const validate = validators.get(version ?? '');
  if (!validate || !validate(value)) throw new Error('Unsupported or invalid artifact verification result');
  if (version === 'aiwg.verify.result.v1') {
    const { nextState: _nextState, ...historical } = value as ArtifactVerificationResult;
    return historical;
  }
  return value as ArtifactResultV2;
}
