// Git-wide extension of the registration gate, using testing-quality byte identities.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globSync } from 'glob';
import { inventoryIdentity } from '../../agentic/code/addons/testing-quality/lib/inventory.mjs';
import { digest } from '../../agentic/code/addons/testing-quality/lib/contracts.mjs';
import { sourceRunner } from './source-runner.mjs';
import { commands, unprefixed, workflowRunSteps } from './workflow-commands.mjs';
import { cohorts, cohortRules, cohortFor, coverageOverlays, codePath, jsPath, testName, inputPath, disposition } from './census-policy.mjs';

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Census git ${args[0]} failed: ${result.error?.message ?? result.stderr}`);
  return result.stdout;
}

// Literal script/CI references are independent of filename and runner API
// discovery. Preserve cwd and commands as declarations, never execution receipts.
async function entryPoints(root, population) {
  const diagnostics = new Map();
  const byFile = new Map();
  const declarations = [];
  function inspect(command, cwd, owner, testContext) {
    declarations.push({ owner, cwd, command, evidence: 'static declaration' });
    for (const raw of commands(command)) {
      const words = unprefixed(raw);
      if (words[0] === 'cd' && words[1]) { cwd = path.posix.join(cwd, words[1]); continue; }
      if (!['node', 'tsx', 'ts-node', 'python', 'python3', 'bash', 'sh', 'npx'].includes(words[0])) continue;
      for (let index = 1; index < words.length; index++) {
        const word = words[index];
        if (['--config', '--outputFile', '--reporter'].includes(word)) { index++; continue; }
        if (!codePath.test(word) || /[$*?{}]/.test(word)) continue;
        const file = path.posix.normalize(path.posix.join(cwd, word));
        if (!population.has(file) || !testContext) continue;
        if (!byFile.has(file)) byFile.set(file, []);
        byFile.get(file).push({ id: owner, runner: 'custom', cwd, command });
      }
    }
  }
  for (const file of [...population].filter(file => path.posix.basename(file) === 'package.json')) {
    try {
      const { data } = await inventoryIdentity(root, file);
      const pkg = JSON.parse(data.toString('utf8'));
      for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
        if (typeof command !== 'string') throw new Error(`Non-string script: ${name}`);
        inspect(command, path.posix.dirname(file), `${file}#${name}`, /^(?:test|e2e|uat|smoke)(?:$|:)/.test(name));
      }
    } catch (error) { diagnostics.set(file, `Script reconciliation failed: ${error.message}`); }
  }
  for (const file of globSync(['.gitea/workflows/*.{yaml,yml}', '.github/workflows/*.{yaml,yml}'], { cwd: root }).sort()) {
    if (!population.has(file)) continue;
    try {
      const { data } = await inventoryIdentity(root, file);
      for (const step of workflowRunSteps(data.toString('utf8'))) {
        // A direct CI reference is recorded, but only explicit test commands make
        // an otherwise ordinary source file an executable candidate.
        inspect(step.run, step['working-directory'] ?? '.', `${file}#${step.job}:${step.index}`, /(?:--test|pytest|vitest|(?:^|\s)test[:/])/.test(step.run));
      }
    } catch (error) { diagnostics.set(file, `CI reconciliation failed: ${error.message}`); }
  }
  return { byFile, declarations, diagnostics };
}

export async function inventoryCensus(root, registration) {
  root = fs.realpathSync(root);
  const top = fs.realpathSync(git(root, ['rev-parse', '--show-toplevel']).trim());
  if (top !== root) throw new Error('Census root must be the Git worktree root');
  const tracked = new Set(git(root, ['ls-files', '-z', '--cached']).split('\0').filter(Boolean));
  const newFiles = git(root, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  const population = new Set([...tracked, ...newFiles]);
  const { byFile, declarations, diagnostics } = await entryPoints(root, population);
  const registered = new Map(registration.files.map(row => [row.file, row]));
  const laneFiles = new Map();
  for (const lane of registration.configuredLanes ?? []) {
    for (const file of lane.files) {
      if (!laneFiles.has(file)) laneFiles.set(file, []);
      laneFiles.get(file).push({ id: lane.id, runner: lane.runner });
    }
  }
  const reviewedByPath = new Map((registration.reviewedDispositions ?? []).filter(entry => !entry.failures.length).map(entry => [entry.path, entry]));
  const files = [];
  for (const file of [...population].sort()) {
    const row = { path: file, tracked: tracked.has(file), cohort: null, cohortIssue: null, reviewStatus: 'unreviewed',
      sourceHash: null, lineCount: null, role: null, owningRunnerConfigs: [], signals: [], reasons: [] };
    try {
      const { data, hash, lineCount } = await inventoryIdentity(root, file);
      row.sourceHash = `sha256:${hash}`;
      row.lineCount = lineCount;
      const body = data.toString('utf8');
      // Scan every JS/TS source, including files without a screening string.
      // Python filenames alone do not establish that every .py file is a test.
      const runner = jsPath.test(file) || (file.endsWith('.py') && (testName.test(file) || /(?:def test_|unittest\.TestCase)/.test(body)))
        ? sourceRunner(file, body) : 'unknown';
      const owners = laneFiles.get(file) ?? registered.get(file)?.lanes ?? [];
      const scriptOwners = byFile.get(file) ?? [];
      if (testName.test(file)) row.signals.push('filename');
      if (runner !== 'unknown') row.signals.push('runner-api');
      if (owners.length) row.signals.push('configured-discovery');
      if (scriptOwners.length) row.signals.push('script-or-ci');
      if (inputPath.test(file)) row.signals.push('input-path');
      const reviewed = reviewedByPath.get(file);
      const result = reviewed ?? disposition(file, { runner, owners, scriptOwners });
      // Generated plugin copies do not acquire an independent execution owner
      // from embedded runner imports; their source is audited separately.
      const mirror = result.role === 'generated mirror';
      row.role = mirror ? 'generated mirror' : result.role;
      row.reason = mirror ? 'Plugin packaging output governed by lint:plugin-copies; no independent execution claim.' : result.reason;
      row.runner = runner;
      row.owningRunnerConfigs = owners.filter(owner => !coverageOverlays.has(owner.id)).map(owner => owner.id);
      row.coverageOverlays = owners.filter(owner => coverageOverlays.has(owner.id)).map(owner => owner.id);
      row.entryPoints = scriptOwners;
      if (reviewed) {
        row.reviewedDisposition = reviewed;
        row.ownershipKind = reviewed.owner.kind;
        if (['input', 'scaffold'].includes(reviewed.owner.kind) && owners.length) row.reasons.push('Non-executable reviewed boundary is now discovered by a runner.');
        if (reviewed.owner.kind === 'manual') {
          row.manualOwner = 'manual';
          if (owners.length || scriptOwners.length) row.reasons.push('Manual boundary acquired an automated entry point; review required.');
        }
        if (reviewed.owner.kind === 'ci') {
          if (row.owningRunnerConfigs.some(id => id !== reviewed.owner.id)) row.reasons.push('Reviewed custom boundary acquired another configured owner.');
          row.owningRunnerConfigs = [reviewed.owner.id];
        }
      }
      if (row.role === 'executable test' && !mirror && reviewed?.owner.kind !== 'manual') {
        // Multiple aliases can invoke one manual file; prefer configured lanes.
        if (!row.owningRunnerConfigs.length && scriptOwners.length) {
          const unique = [...new Set(scriptOwners.map(owner => `${owner.cwd}\0${owner.command}`))];
          if (unique.length === 1) row.owningRunnerConfigs = [scriptOwners[0].id];
          else row.reasons.push('Multiple literal test entry points without a configured owning lane.');
        }
        if (row.owningRunnerConfigs.length !== 1) row.reasons.push(`Expected one execution owner, found ${row.owningRunnerConfigs.length}.`);
        for (const owner of owners) {
          if (owner.runner && runner !== 'unknown' && owner.runner !== (runner === 'node-file-harness' ? 'node' : runner)) row.reasons.push(`Runner mismatch: ${runner} handed to ${owner.runner} in ${owner.id}.`);
        }
      }
      if (!row.role) row.reasons.push(row.reason);
      if (row.role !== 'non-test') {
        row.cohort = cohortFor(file);
        row.cohortIssue = cohorts.find(entry => entry.id === row.cohort)?.issue ?? null;
      }
    } catch (error) { row.reasons.push(`Unreadable candidate: ${error.message}`); }
    if (diagnostics.has(file)) row.reasons.push(diagnostics.get(file));
    if (registered.get(file)?.unavailableReason) row.unavailableReason = registered.get(file).unavailableReason;
    if (row.role !== 'non-test' && !row.cohort) row.reasons.push('No cohort path rule.');
    files.push(row);
  }
  const totals = { files: files.length, tracked: tracked.size, new: newFiles.length,
    candidates: files.filter(row => row.role !== 'non-test').length, byRole: {}, byRunner: {}, byRunnerType: {}, byOwnershipKind: {}, byCohort: Object.fromEntries(cohorts.map(({ id, issue }) => [id, { issue, files: 0, lines: 0 }])) };
  for (const row of files) {
    const role = row.role ?? 'unresolved';
    totals.byRole[role] = (totals.byRole[role] ?? 0) + 1;
    const runnerType = !row.role ? 'unresolved' : row.role === 'executable test' ? (row.runner === 'unknown' ? 'custom' : row.runner) : 'not-executable';
    totals.byRunnerType[runnerType] = (totals.byRunnerType[runnerType] ?? 0) + 1;
    if (row.cohort) {
      totals.byCohort[row.cohort].files++;
      totals.byCohort[row.cohort].lines += row.lineCount ?? 0;
    }
    const kind = row.ownershipKind ?? (row.role === 'executable test' ? 'runner declaration' : 'not-executable');
    totals.byOwnershipKind[kind] = (totals.byOwnershipKind[kind] ?? 0) + 1;
    for (const owner of row.manualOwner ? ['manual'] : row.owningRunnerConfigs.length ? row.owningRunnerConfigs : ['none']) totals.byRunner[owner] = (totals.byRunner[owner] ?? 0) + 1;
  }
  const generatorRoot = fileURLToPath(new URL('../../', import.meta.url));
  const generatorFiles = ['tools/testing/check-test-registration.mjs', 'tools/testing/test-census.mjs',
    'tools/testing/census-policy.mjs', 'tools/testing/reviewed-boundaries.mjs', 'tools/testing/source-runner.mjs', 'tools/testing/package-runner-ownership.mjs',
    'tools/testing/check-script-lanes.mjs', 'tools/testing/workflow-commands.mjs',
    ...['inventory', 'workspace', 'contracts'].map(name => `agentic/code/addons/testing-quality/lib/${name}.mjs`)];
  const generatorBindings = generatorFiles.map(file => ({ path: file, sourceHash: `sha256:${digest(fs.readFileSync(path.join(generatorRoot, file)))}` }));
  return { schemaVersion: 1, authority: 'source-file-candidates', generatorBindings,
    scope: 'All tracked and nonignored new files; all JS/TS source parsed. Roles are static dispositions, never semantic review.',
    revision: git(root, ['rev-parse', 'HEAD']).trim(),
    populationHash: `sha256:${digest(files.map(({ path, sourceHash }) => ({ path, sourceHash })))}`,
    cohortPolicy: { method: 'first matching ordered path rule for executable tests, inputs and test mirrors only', cohorts, rules: cohortRules },
    reviewedDispositions: registration.reviewedDispositions ?? [],
    lineCountConvention: 'LF bytes plus one for a nonempty final unterminated line; binary assets counted identically.',
    totals, declarations, files, unavailableLanes: registration.unavailableLanes ?? [], registrationErrors: registration.errors,
    unresolved: files.filter(row => row.reasons.length).map(({ path, reasons }) => ({ path, reasons })) };
}

export async function writeCensus(root, ledger, output) {
  root = fs.realpathSync(root);
  if (!output) throw new Error('Census output requires an explicit external --output path');
  const target = path.resolve(output);
  // Resolve the nearest existing parent to reject symlink routes back into Git.
  let parent = target;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const actual = path.resolve(fs.realpathSync(parent), path.relative(parent, target));
  if (actual === root || actual.startsWith(root + path.sep)) throw new Error('Census output must be outside the repository tree');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(ledger, null, 2) + '\n');
  return target;
}
