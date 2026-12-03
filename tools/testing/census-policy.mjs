// Tracker workload partition. First match wins; audit-00/13 have no file cohort.
export const cohorts = [
  ['audit-00', 2317, 'census and runner boundaries'],
  ['audit-01', 2318, 'audit tooling, runner ownership and addon tests'],
  ['audit-02', 2319, 'schemas and protocol conformance'],
  ['audit-03', 2320, 'artifact, storage and dataset tests'],
  ['audit-04', 2321, 'provider and session tests'],
  ['audit-05', 2322, 'CLI, configuration and workspace tests'],
  ['audit-06', 2323, 'service and orchestration tests'],
  ['audit-07', 2324, 'loop, memory and learning tests'],
  ['audit-08', 2325, 'domain libraries and remaining unit tests'],
  ['audit-09', 2326, 'integration, packaging and contract tests'],
  ['audit-10', 2313, 'framework, addon, plugin and tool-local tests'],
  ['audit-11', 2314, 'application and extension-host tests'],
  ['audit-12', 2315, 'live and UAT tests'],
  ['audit-13', 2316, 'final reconciliation'],
].map(([id, issue, title]) => ({ id, issue, title }));
export const cohortRules = [
  ['audit-10', '^(agentic/code|tools)/'],
  ['audit-11', '^(apps|extensions|vscode-extension)/'],
  ['audit-12', '^test/uat/'],
  ['audit-12', '^test/.*(?:[-.]live|[-.]uat)(?:[./-]|$)'],
  ['audit-09', '^test/(integration|contract|smoke|e2e)/'],
  ['audit-01', '^test/(unit|fixtures|helpers)/(addons|testing|testing-quality|audit|ci|lint)/'],
  ['audit-02', '^test/conformance/'],
  ['audit-02', '^test/(unit|fixtures|helpers)/(schema|schemas|validation|mission-protocol|a2a|uhp)/'],
  ['audit-03', '^test/(unit|fixtures|helpers)/(artifacts|storage|dataset|persistence|resources|migrations)/'],
  ['audit-04', '^test/(unit|fixtures|helpers)/(providers|models|sessions|auth)/'],
  ['audit-05', '^test/(unit|fixtures|helpers)/(cli|config|workspace|installation|deploy|update|manifest)/'],
  ['audit-06', '^test/(unit|fixtures|helpers)/(mcp|serve|daemon|agents|workflow|flow|effects|jobs|messaging|channel|mc-bridge|hooks|gates)/'],
  ['audit-07', '^test/(unit|fixtures|helpers)/(ralph|ralph-external|memory|reflections|rlm|learning)/'],
  // Production source can contain inline tests or test inputs.
  ['audit-01', '^src/testing/'],
  ['audit-02', '^src/(schemas|protocols)/'],
  ['audit-03', '^src/(artifacts|storage|dataset|persistence)/'],
  ['audit-04', '^src/(providers|models|sessions)/'],
  ['audit-05', '^src/(cli|config|workspace)/'],
  ['audit-06', '^src/(mcp|serve|daemon|orchestration)/'],
  ['audit-07', '^src/(ralph|memory|learning)/'],
  ['audit-08', '^'],
];
export const coverageOverlays = new Set([
  'config/vitest.audit-foundations-coverage.config.js',
  'config/vitest.testing-quality-coverage.config.js',
]);
export const codePath = /\.(?:[cm]?[jt]sx?|py|sh|bash|go|rs|java|cs)$/;
export const jsPath = /\.[cm]?[jt]sx?$/;
export const testName = /(?:^|\/)(?:smoke\.[cm]?[jt]s|test[-_][^/]*|[^/]*[-_.](?:test|spec|uat)(?:\.[^/]*)?|[^/]*_test\.[^/]+)$/;
export const inputPath = /(?:^|\/)(?:fixtures|__fixtures__|test-fixtures|templates)(?:\/|$)/;
export const supportPath = /(?:^|\/)(?:test|tests|uat|conformance)\/(?:helpers|support|utils|setup)(?:\/|\.)|(?:^|\/)test\/.*(?:setup|helper)\.[cm]?[jt]s$/;

export function cohortFor(file) {
  return cohortRules.find(([, pattern]) => new RegExp(pattern).test(file))?.[0] ?? null;
}

// Reasons describe source purpose, not semantic correctness.
const nonTests = new Map([
  ['src/testing/generators/test-case-generator.ts', 'Production generator of test-case specifications.'],
  ['src/testing/generators/test-code-generator.ts', 'Production generator of test source.'],
  ['src/policy/repo-access-workspace-spec.ts', 'Production workspace-specification policy adapter.'],
  ['tools/testing/test-census.mjs', 'Ownership census implementation, not an executable suite.'],
  ['tools/testing/run-default-lane.mjs', 'Runner orchestration wrapper, not a suite.'],
  ['tools/ci/run-with-hang-report.mjs', 'CI subprocess diagnostics wrapper, not a suite.'],
  ['tools/contrib/test-contribution.mjs', 'Product contribution-quality command, not a suite.'],
  ['agentic/code/addons/testing-quality/commands/test-conformance.mjs', 'Product test-conformance command, not a suite.'],
  ['agentic/code/behaviors/test-watcher/scripts/run-changed-test.sh', 'Changed-test invocation wrapper, not a suite.'],
  ['agentic/code/addons/testing-quality/adapters/pytest_reporter.py', 'Pytest reporting adapter, not a test module.'],
]);
const helpers = new Map([
  ['test/unit/ralph/run-tests.mjs', 'Alternate Node test runner entry point, not a suite.'],
  ['test/unit/decision/d29-test-support.mjs', 'Reusable D29 test support.'],
  ['test/unit/mcp/worker-invoke-launch-preparation.ts', 'Shared worker launch preparation cases imported by owning suites.'],
]);

export function disposition(file, { runner, owners, scriptOwners }) {
  if (file.startsWith('agentic/code/plugins/') && (runner !== 'unknown' || testName.test(file) || (inputPath.test(file) && !/(?:^|\/)templates\//.test(file)) || supportPath.test(file))) return { role: 'generated mirror', reason: 'Plugin packaging output governed by lint:plugin-copies.' };
  const template = /(?:^|\/)templates\//.test(file);
  if (template && !owners.length && !scriptOwners.length) {
    const example = codePath.test(file) && (runner !== 'unknown' || testName.test(file));
    return { role: example ? 'fixture/helper' : 'non-test', reason: example
      ? 'Test-source template consumed as an example input, not independently discovered.'
      : 'Product template asset without test discovery or a test-script entry point.' };
  }
  const input = (inputPath.test(file) && !template) || supportPath.test(file) || /[-.]fixtures\.[cm]?[jt]s$|-helper\.[cm]?[jt]s$/.test(file);
  if (input && !owners.length && !file.endsWith('.py')) return { role: 'fixture/helper', reason: 'Input/template/support path; embedded runner code is consumed as input, not independently discovered.' };
  if (helpers.has(file) && !owners.length) return { role: 'fixture/helper', reason: helpers.get(file) };
  if ((nonTests.has(file) || file.startsWith('config/')) && runner === 'unknown' && !owners.length) return { role: 'non-test', reason: nonTests.get(file) ?? 'Runner/lane configuration, not a suite.' };
  if (runner !== 'unknown' || owners.length || scriptOwners.length) {
    return { role: 'executable test', reason: 'Runner API, configured discovery, or literal test-script entry point.' };
  }
  if (input) return { role: 'fixture/helper', reason: 'Input/template/support path; not independently discovered.' };
  if (codePath.test(file) && testName.test(file)) return { role: null, reason: 'Test-like source filename without a known runner or input disposition.' };
  if (codePath.test(file) && /(?:^|\/)(?:test|tests|uat)\//.test(file)) return { role: 'fixture/helper', reason: 'Non-suite source in a test tree; support/input for the owning test workload, with no independent execution claim.' };
  return { role: 'non-test', reason: codePath.test(file)
    ? 'No runner API, configured test discovery, test-script entry point, or input/support path; source reconciled statically, semantic review pending.'
    : 'Non-source asset/configuration/document; no configured test discovery or test-script entry point.' };
}
