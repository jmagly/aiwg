// Load versioned contracts from their existing schema owner; validate JSON without I/O references.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { stableJson } from '../mission-protocol/worker-contract-json.js';
export { stableJson };

export class StepContractError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); }
}
let owner: Record<string, any> | undefined;
export function playbookSchema(): Record<string, any> {
  if (owner) return owner;
  let root = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const file = join(root, 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-playbook.schema.json');
    if (existsSync(file)) { owner = JSON.parse(readFileSync(file, 'utf8')); return owner!; }
    const parent = dirname(root);
    if (parent === root) throw new StepContractError('FLOW_SCHEMA_UNAVAILABLE', 'Cannot locate playbook schema');
    root = parent;
  }
}
export function strictAjv(): Ajv { return addFormats(new Ajv({ strict: true, strictRequired: false, allErrors: true })); }
const fragments = new Map<string, ValidateFunction>();
export function validateStepField(definition: string, value: unknown): void {
  let check = fragments.get(definition);
  if (!check) {
    const ajv = strictAjv(), schema = playbookSchema();
    ajv.addSchema(schema);
    check = ajv.compile({ $ref: `${schema.$id}#/definitions/${definition}` });
    fragments.set(definition, check);
  }
  if (!check(value)) throw new StepContractError('FLOW_CONTRACT_INVALID', `${definition}: ${JSON.stringify(check.errors)}`);
}
export function compileStepValue(schema: Record<string, unknown>): ValidateFunction {
  try { return strictAjv().compile(schema); }
  catch (error) { throw new StepContractError('FLOW_CONTRACT_INVALID', `Invalid local JSON Schema: ${String(error)}`); }
}
export function checkStepValue(check: ValidateFunction, value: unknown, code: string, id: string): void {
  if (value === undefined || !check(value)) throw new StepContractError(code, `Step ${id}: ${JSON.stringify(check.errors)}`);
}
