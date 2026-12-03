import { describe, expect, it } from 'vitest';
import { cohorts, cohortRules, cohortFor } from '../../../tools/testing/census-policy.mjs';

// Pin tracker identity separately from rule order; old round-1 numbering fails.
const examples = [
  ['test/unit/testing/test-census.test.mjs', 'audit-01'],
  ['test/unit/addons/quality.test.ts', 'audit-01'],
  ['test/fixtures/testing-quality/native-extension/test_native_extension.py', 'audit-01'],
  ['test/unit/schema/contracts.test.ts', 'audit-02'],
  ['test/conformance/executor-v1/register/register.test.mjs', 'audit-02'],
  ['test/unit/artifacts/archive.test.ts', 'audit-03'],
  ['test/unit/storage/backup.test.ts', 'audit-03'],
  ['test/unit/dataset/query.test.ts', 'audit-03'],
  ['test/unit/providers/sdk.test.ts', 'audit-04'],
  ['test/fixtures/providers/pi/pi-stub.mjs', 'audit-04'],
  ['test/unit/sessions/import.test.ts', 'audit-04'],
  ['test/unit/cli/flags.test.ts', 'audit-05'],
  ['test/unit/config/models.test.ts', 'audit-05'],
  ['test/unit/workspace/paths.test.ts', 'audit-05'],
  ['test/unit/mcp/server.test.ts', 'audit-06'],
  ['test/unit/serve/session.test.ts', 'audit-06'],
  ['test/unit/workflow/gate.test.ts', 'audit-06'],
  ['test/unit/ralph/loop.test.mjs', 'audit-07'],
  ['test/unit/memory/recall.test.ts', 'audit-07'],
  ['test/unit/learning/model.test.ts', 'audit-07'],
  ['test/unit/decision/statistics.test.ts', 'audit-08'],
  ['test/unit/regexp.test.ts', 'audit-08'],
  ['test/helpers/windows-simulation.mjs', 'audit-08'],
  ['test/integration/artifacts/archive.test.ts', 'audit-09'],
  ['test/contract/package.test.mjs', 'audit-09'],
  ['test/smoke/pack.test.js', 'audit-09'],
  ['agentic/code/frameworks/sdlc-complete/test/unit/cli/test.test.ts', 'audit-10'],
  ['agentic/code/addons/quality/test/unit/test.test.ts', 'audit-10'],
  ['agentic/code/plugins/quality/test/unit/test.test.ts', 'audit-10'],
  ['tools/ralph-external/loop.test.mjs', 'audit-10'],
  ['tools/ci/fortemi-session-api-test.rs', 'audit-10'],
  ['tools/ralph-external/manual-provider-test.sh', 'audit-10'],
  ['apps/cockpit/web/src/view.test.tsx', 'audit-11'],
  ['vscode-extension/test/suite/extension.test.ts', 'audit-11'],
  ['extensions/host/test/live.test.ts', 'audit-11'],
  ['test/uat/cli/flags.test.ts', 'audit-12'],
  ['test/integration/service-live.test.ts', 'audit-12'],
];
describe('tracker cohort partition', () => {
  it('binds every cohort to its tracker issue and leaves census/reconciliation empty', () => {
    expect(cohorts.map(({ id, issue }) => [id, issue])).toEqual([
      ['audit-00', 2317], ['audit-01', 2318], ['audit-02', 2319], ['audit-03', 2320],
      ['audit-04', 2321], ['audit-05', 2322], ['audit-06', 2323], ['audit-07', 2324],
      ['audit-08', 2325], ['audit-09', 2326], ['audit-10', 2313], ['audit-11', 2314],
      ['audit-12', 2315], ['audit-13', 2316],
    ]);
    expect(cohortRules.some(([id]) => ['audit-00', 'audit-13'].includes(id))).toBe(false);
  });
  it.each(examples)('assigns %s exactly once to %s', (file, expected) => {
    expect(cohortFor(file)).toBe(expected);
    // A first-match partition selects one rule even where broad fallbacks overlap.
    const match = cohortRules.find(([, pattern]) => new RegExp(pattern).test(file));
    expect(match[0]).toBe(expected);
  });
});
