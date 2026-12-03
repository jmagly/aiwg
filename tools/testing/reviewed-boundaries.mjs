// Exact reviewed exceptions to discovery, with live owner-reference checks.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { commands, unprefixed, workflowRunSteps } from './workflow-commands.mjs';

const cockpitOwner = 'apps/cockpit/package.json#smoke';
const nativeOwner = 'tools/ci/verify-aiwg-fortemi-session-receipt.mjs';
export const reviewedBoundaries = [
  ...['bridge/src/smoke.mjs', 'mock-executor/src/smoke.mjs'].map(relative => ({
    path: `apps/cockpit/${relative}`, role: 'executable test',
    owner: { kind: 'ci', id: cockpitOwner, source: 'apps/cockpit/package.json', script: 'smoke', reference: relative },
    evidence: [{ path: '.gitea/workflows/ci.yml', includes: ['npm --prefix apps/cockpit run smoke'] }],
    reason: 'Offline assertion harness invoked by the CI-owned Cockpit aggregate smoke; nested aliases are not duplicate owners.',
  })),
  {
    path: 'test/fixtures/testing-quality/native-extension/test_native_extension.py', role: 'fixture/helper',
    owner: { kind: 'input', id: 'test/unit/addons/testing-quality-mutation.test.ts',
      source: 'test/unit/addons/testing-quality-mutation.test.ts', reference: 'test/fixtures/testing-quality/native-extension/test_native_extension.py' },
    evidence: [{ path: 'test/unit/addons/testing-quality-mutation.test.ts', includes: ["runPreflight('--import-file', fixture)"] }],
    reason: 'Imported by the native-extension preflight regression as input. Its pytest function is not executed by that regression.',
  },
  {
    path: 'tools/ci/fortemi-session-api-test.rs', role: 'executable test',
    owner: { kind: 'ci', id: nativeOwner, source: nativeOwner, reference: 'tools/ci/fortemi-session-api-test.rs' },
    evidence: [
      { path: nativeOwner, includes: ['writeFileSync(harness, readFileSync(', 'include!(', "run('cargo', ['test'", 'tests::aiwg_session_full_v1_api_conformance'] },
      { path: '.gitea/workflows/fortemi-shard-conformance.yml', includes: [`node ${nativeOwner} --server-checkout /tmp/aiwg-fortemi-consumer`] },
    ],
    reason: 'Injected into a disposable pinned Fortemi source copy, then executed by exact cargo test filter in fortemi-shard-conformance; requires its database and native platform.',
  },
  {
    path: 'tools/ralph-external/manual-provider-test.sh', role: 'executable test',
    owner: { kind: 'manual', id: 'manual', source: 'docs/agent-loop/manual-provider-testing.md', reference: 'tools/ralph-external/manual-provider-test.sh' },
    evidence: [], reason: 'Documented operator-run real-provider diagnostic with scratch workspace and bounded loop; never a CI execution claim.',
  },
  {
    path: 'tools/cli/test-status-display.mjs', role: 'executable test',
    owner: { kind: 'manual', id: 'manual', source: 'tools/cli/README.md', reference: 'node tools/cli/test-status-display.mjs' },
    evidence: [], reason: 'Documented visual formatting diagnostic with fixed /tmp registry and caught scenario errors; manual inspection, not CI assertions.',
  },
  {
    path: 'src/mcp/test-simple.mjs', role: 'executable test',
    owner: { kind: 'manual', id: 'manual', source: 'tools/testing/README-census.md', reference: 'node src/mcp/test-simple.mjs' },
    evidence: [], reason: 'Standalone eight-case stdio MCP diagnostic spawns server.mjs and writes artifacts in its cwd. No package/CI invocation; manual scratch-workspace lane only.',
  },
  {
    path: 'test/conformance/executor-v1/runner.mjs', role: 'non-test', scaffold: true,
    owner: { kind: 'scaffold', id: 'executor-v1 scaffold', source: 'docs/contracts/conformance.md', reference: 'test/conformance/executor-v1/runner.mjs' },
    evidence: [{ path: 'config/vitest.conformance.config.js', includes: ['test/conformance/executor-v1/**/*.test.mjs'] }],
    reason: 'Dormant bootstrap scaffold: describe plus beforeAll/afterAll and capability reporting, no test cases. Not imported or selected by the conformance include glob.',
  },
];

function hasCases(file, body) {
  const source = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true);
  let found = false;
  function visit(node) {
    if (ts.isCallExpression(node) && /^(it|test)(\.|$)/.test(node.expression.getText(source))) found = true;
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

export function inspectReviewedBoundaries(root, entries = [], sourceFiles = [], invokedScripts = []) {
  const records = [];
  const errors = [];
  const seen = new Set();
  for (const entry of entries) {
    const failures = [];
    const bindings = [];
    function read(file) {
      if (typeof file !== 'string' || path.isAbsolute(file) || file.split('/').includes('..') || /[*?{}]/.test(file)) throw new Error('Expected exact relative path');
      const absolute = fs.realpathSync(path.join(root, file));
      if (!absolute.startsWith(fs.realpathSync(root) + path.sep)) throw new Error(`Evidence escapes repository: ${file}`);
      const data = fs.readFileSync(absolute);
      bindings.push({ path: file, sourceHash: `sha256:${createHash('sha256').update(data).digest('hex')}` });
      return data.toString('utf8');
    }
    try {
      if (seen.has(entry.path)) throw new Error('Duplicate reviewed disposition');
      seen.add(entry.path);
      const body = read(entry.path);
      if (!['executable test', 'fixture/helper', 'non-test'].includes(entry.role) || !entry.reason?.trim()) throw new Error('Disposition requires role and reason');
      const owner = entry.owner;
      if (!['ci', 'manual', 'input', 'scaffold'].includes(owner?.kind) || !owner.id || !owner.reference?.trim()) throw new Error('Disposition requires exact owner reference');
      if (owner.kind === 'manual' && owner.id !== 'manual') throw new Error('Manual owner must be manual');
      let referenceBody = read(owner.source);
      if (owner.script) {
        referenceBody = JSON.parse(referenceBody).scripts?.[owner.script] ?? '';
        const actual = commands(referenceBody).some(raw => {
          const words = unprefixed(raw);
          return words[0] === 'node' && words[1] === owner.reference;
        });
        if (!actual) throw new Error('Owning script no longer invokes the exact file');
      } else if (!referenceBody.includes(owner.reference)) throw new Error('Owner no longer references file');
      for (const item of entry.evidence ?? []) {
        const source = read(item.path);
        const text = /\.ya?ml$/.test(item.path) ? workflowRunSteps(source).map(step => step.run).join('\n') : source;
        if (!item.includes.length || item.includes.some(fragment => !text.includes(fragment))) throw new Error(`Owner evidence no longer references boundary: ${item.path}`);
      }
      if (owner.kind === 'manual') {
        for (const file of sourceFiles) {
          if (path.posix.basename(file) === 'package.json') {
            const scripts = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).scripts ?? {};
            if (Object.entries(scripts).some(([name, command]) => invokedScripts.includes(`${path.posix.dirname(file)}#${name}`)
              && typeof command === 'string' && commands(command).some(words => words.includes(entry.path)
              || words.includes(path.posix.relative(path.posix.dirname(file), entry.path))))) throw new Error(`Manual boundary now invoked by ${file}`);
          } else if (/\.ya?ml$/.test(file)) {
            if (workflowRunSteps(fs.readFileSync(path.join(root, file), 'utf8')).some(step => commands(step.run).some(words => words.includes(entry.path)))) throw new Error(`Manual boundary now invoked by ${file}`);
          }
        }
      }
      if (entry.scaffold) {
        if (hasCases(entry.path, body)) throw new Error('Scaffold now declares test cases');
        for (const file of sourceFiles) {
          if (file === entry.path || !/\.[cm]?[jt]sx?$/.test(file)) continue;
          const source = fs.readFileSync(path.join(root, file), 'utf8');
          if (!source.includes(path.posix.basename(entry.path))) continue;
          const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
          const imports = [];
          function visit(node) {
            if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
            if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(parsed) === 'require') && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) imports.push(node.arguments[0].text);
            ts.forEachChild(node, visit);
          }
          visit(parsed);
          if (imports.some(specifier => specifier.startsWith('.') && path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) === entry.path)) throw new Error(`Scaffold now imported by ${file}`);
        }
      }
    } catch (error) { failures.push(error.message); }
    const record = { ...entry, reviewStatus: failures.length ? 'unresolved' : 'reviewed boundary', bindings, failures };
    records.push(record);
    errors.push(...failures.map(reason => `${entry.path}: stale/invalid reviewed disposition: ${reason}`));
  }
  return { records, errors };
}
