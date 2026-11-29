// Validate advisory MAST annotations on existing mission and worker retry records.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { findPackageRoot } from '../cli/find-package-root.js';

export interface FailureModeLabel {
  id: '1.1' | '1.2' | '1.3' | '1.4' | '1.5' | '2.1' | '2.2' | '2.3' | '2.4' | '2.5' | '2.6' | '3.1' | '3.2' | '3.3';
  category: 'specification-system-design' | 'inter-agent-misalignment' | 'task-verification';
  /** Trace locator plus the observed behavior supporting this label. */
  evidence: string;
  labeler: 'human' | 'judge';
  /** Human rubric revision or exact judge configuration, never an inferred identity. */
  labelerVersion: string;
}

let validator: ValidateFunction | undefined;
function labelValidator(): ValidateFunction {
  if (!validator) {
    const directory = dirname(fileURLToPath(import.meta.url));
    const root = findPackageRoot(directory);
    if (!root) throw new Error('failureModes: AIWG package root unavailable');
    const bundled = join(directory, 'mast-failure-modes.v1.schema.json');
    const schema = JSON.parse(readFileSync(existsSync(bundled) ? bundled : join(root,
      'agentic/code/addons/aiwg-utils/schemas/mast-failure-modes.v1.schema.json'), 'utf8'));
    const ajv = new Ajv2020({ strict: true, allErrors: true });
    ajv.addSchema(schema);
    validator = ajv.compile({ $ref: `${schema.$id}#/$defs/failureModes` });
  }
  return validator;
}

/** Omission remains omission; malformed supplied labels fail rather than being inferred or repaired. */
export function copyFailureModes(value: unknown): FailureModeLabel[] | undefined {
  if (value === undefined) return undefined;
  const validate = labelValidator();
  if (!validate(value)) throw new Error(`Invalid failureModes: ${JSON.stringify(validate.errors)}`);
  return structuredClone(value) as FailureModeLabel[];
}

/** The host supplies the diagnosis; labels never determine failure status or retry eligibility. */
export function annotateMissionFailure<T extends { failureModes?: FailureModeLabel[] }>(result: T,
  labelFailure?: (failure: Readonly<T>) => FailureModeLabel[] | undefined): void {
  const labels = copyFailureModes(labelFailure?.(structuredClone(result)));
  if (labels !== undefined) result.failureModes = labels;
}
