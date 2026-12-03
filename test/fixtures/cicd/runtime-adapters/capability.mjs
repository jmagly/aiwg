// Offline CI-env fixture driver for the existing reviewed runtime boundary.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const priorExitCode = Number(process.env.CI_PRIOR_EXIT_CODE ?? 0);
let result;
try {
  const root = process.env.AIWG_ROOT;
  if (!root) throw new Error('reviewed AIWG_ROOT required');
  const fromRoot = file => import(pathToFileURL(join(root, file)).href);
  const { loadConstraintRegistry } = await fromRoot('agentic/code/frameworks/cicd-complete/validators/constraints.mjs');
  const { runBoundCapability } = await fromRoot('agentic/code/frameworks/cicd-complete/validators/runtime-bindings.mjs');
  const { buildOpsSchemaRegistry } = await fromRoot('tools/validation/ops-template-conformance.mjs');
  const bindings = JSON.parse(readFileSync(process.env.CI_BINDINGS, 'utf8'));
  result = runBoundCapability(bindings, process.env.CI_BINDING, buildOpsSchemaRegistry(root), {
    workspace: process.cwd(), validateBindings: loadConstraintRegistry().validateBindings,
    capability: process.env.CI_CAPABILITY, inputs: JSON.parse(process.env.CI_INPUTS), priorExitCode,
    retry: JSON.parse(process.env.CI_RETRY ?? '{"max_attempts":1}'),
  });
} catch (error) { result = { exitCode: priorExitCode || 1, diagnostics: [error.message] }; }
process.stdout.write(JSON.stringify(result));
process.exitCode = result.exitCode;
