/**
 * Tests for Ralph CLI multi-loop support
 *
 * @module test/unit/ralph/ralph-cli-multiloop
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { registerResumeCases } from '../../helpers/ralph-cli-resume-cases.mjs';
import { MultiLoopStateManager } from '../../../tools/ralph/state-manager-sync.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph workspace;$literal-cli-'));
const RALPH_DIR = path.join(TEST_DIR, '.aiwg', 'ralph');

function cleanupTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
}

function runCli(args, options = {}, execute = execFileSync) {
  const cliPath = path.join(__dirname, '../../../tools/ralph/ralph-cli.mjs');

  try {
    const output = execute(process.execPath, [cliPath, ...args], {
      cwd: TEST_DIR,
      encoding: 'utf8',
      ...options,
      timeout: 60_000,
    });
    return { success: true, output };
  } catch (err) {
    return { success: false, output: err.stdout || '', error: err.stderr || err.message };
  }
}

function runStatus(args = [], options = {}, execute = execFileSync) {
  const cliPath = path.join(__dirname, '../../../tools/ralph/ralph-status.mjs');

  try {
    const output = execute(process.execPath, [cliPath, ...args], {
      cwd: TEST_DIR,
      encoding: 'utf8',
      ...options,
      timeout: 60_000,
    });
    return { success: true, output };
  } catch (err) {
    return { success: false, output: err.stdout || '', error: err.stderr || err.message };
  }
}

function runAbort(args = [], options = {}, execute = execFileSync) {
  const cliPath = path.join(__dirname, '../../../tools/ralph/ralph-abort.mjs');

  try {
    const output = execute(process.execPath, [cliPath, ...args], {
      cwd: TEST_DIR,
      encoding: 'utf8',
      ...options,
      timeout: 60_000,
    });
    return { success: true, output };
  } catch (err) {
    return { success: false, output: err.stdout || '', error: err.stderr || err.message };
  }
}

function runResume(args = [], options = {}, execute = execFileSync) {
  const cliPath = path.join(__dirname, '../../../tools/ralph/ralph-resume.mjs');

  try {
    const output = execute(process.execPath, [cliPath, ...args], {
      cwd: TEST_DIR,
      encoding: 'utf8',
      ...options,
      timeout: 60_000,
    });
    return { success: true, output };
  } catch (err) {
    return { success: false, output: err.stdout || '', error: err.stderr || err.message };
  }
}

it('all Ralph helpers preserve spaces and shell syntax in argument arrays', () => {
  const args = ['task with spaces; $(echo expanded)', '--completion', "it's literal"];
  for (const run of [runCli, runStatus, runAbort, runResume]) {
    const result = run(args, {}, (executable, actualArgs) => {
      assert.strictEqual(executable, process.execPath);
      assert.deepStrictEqual(actualArgs.slice(1), args);
      return 'literal output';
    });
    assert.strictEqual(result.output, 'literal output');
  }
});

describe('Ralph CLI Multi-Loop Support', () => {
  beforeEach(() => {
    cleanupTestDir();
    fs.mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(() => {
    cleanupTestDir();
  });

  describe('ralph list', () => {
    it('should show no loops when none exist', () => {
      const result = runCli(['list']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /No active Ralph loops/);
    });

    it('should list all active loops', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      // Create multiple loops
      stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test passes',
        maxIterations: 10,
      });

      stateManager.createLoop({
        task: 'Add coverage',
        completion: 'coverage >= 80%',
        maxIterations: 5,
      });

      const result = runCli(['list']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /Active Ralph Loops \(2\/4\)/);
      assert.match(result.output, /Fix tests/);
      assert.match(result.output, /Add coverage/);
    });

    it('should show loop details in list', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      stateManager.createLoop({
        task: 'Convert to TypeScript',
        completion: 'tsc passes',
        maxIterations: 20,
        priority: 'high',
        tags: ['refactoring', 'typescript'],
      });

      const result = runCli(['list']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /Convert to TypeScript/);
      assert.match(result.output, /Priority: high/);
      assert.match(result.output, /Tags: refactoring, typescript/);
    });
  });

  describe('ralph creation with --loop-id', () => {
    it('preserves task and completion arguments containing shell syntax', () => {
      const task = 'Fix tests; $(echo expanded) "quoted"';
      const completion = "npm test && echo 'done'";
      const result = runCli([task, '--completion', completion, '--loop-id', 'literal-args']);
      assert.strictEqual(result.success, true);
      const state = new MultiLoopStateManager(TEST_DIR).getLoopState('literal-args');
      assert.strictEqual(state.task, task);
      assert.strictEqual(state.completion, completion);
    });

    it('should create loop with custom loop ID', () => {
      const result = runCli(
        ['Fix tests', '--completion', 'npm test', '--loop-id', 'custom-loop-123']
      );

      assert.strictEqual(result.success, true);
      assert.match(result.output, /Loop ID: custom-loop-123/);

      const stateManager = new MultiLoopStateManager(TEST_DIR);
      const state = stateManager.getLoopState('custom-loop-123');

      assert.strictEqual(state.task, 'Fix tests');
    });

    it('should auto-generate loop ID if not provided', () => {
      const result = runCli(['Fix failing tests', '--completion', 'npm test']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /Loop ID: ralph-fix-failing-tests-/);
    });

    it('should enforce MAX_CONCURRENT_LOOPS', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      // Create 4 loops (max)
      for (let i = 0; i < 4; i++) {
        stateManager.createLoop({
          task: `Task ${i}`,
          completion: 'done',
          maxIterations: 10,
        });
      }

      // Try to create 5th
      const result = runCli(['Fifth task', '--completion', 'done']);

      assert.strictEqual(result.success, false);
      assert.match(result.error, /4 loops already active/);
      assert.match(result.error, /max: 4/);
    });

    it('should allow --force to override MAX_CONCURRENT_LOOPS', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      // Create 4 loops
      for (let i = 0; i < 4; i++) {
        stateManager.createLoop({
          task: `Task ${i}`,
          completion: 'done',
          maxIterations: 10,
        });
      }

      // Force create 5th
      const result = runCli(['Fifth task', '--completion', 'done', '--force']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /Loop ID: ralph-fifth-task-/);
    });
  });

  describe('ralph-status', () => {
    it('should show message when no loops exist', () => {
      const result = runStatus();

      assert.strictEqual(result.success, true);
      assert.match(result.output, /No Ralph loops found/);
    });

    it('should auto-detect single loop', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);
      const { loopId } = stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test',
        maxIterations: 10,
      });

      const result = runStatus();

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(loopId));
      assert.match(result.output, /Fix tests/);
      assert.match(result.output, /Status: RUNNING/);
    });

    it('should require --loop-id when multiple loops exist', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.createLoop({
        task: 'Task 2',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runStatus();

      assert.strictEqual(result.success, false);
      assert.match(result.error, /Multiple Ralph loops active \(2\)/);
      assert.match(result.error, /Specify --loop-id/);
    });

    it('should show specific loop with --loop-id', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId: loop1 } = stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.createLoop({
        task: 'Task 2',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runStatus(['--loop-id', loop1]);

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(loop1));
      assert.match(result.output, /Task 1/);
      assert.doesNotMatch(result.output, /Task 2/);
    });

    it('should show all loops with --all', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.createLoop({
        task: 'Task 2',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runStatus(['--all']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /All Active Ralph Loops \(2\)/);
      assert.match(result.output, /Task 1/);
      assert.match(result.output, /Task 2/);
    });

    it('should support --json output', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId } = stateManager.createLoop({
        task: 'Test task',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runStatus(['--loop-id', loopId, '--json']);

      assert.strictEqual(result.success, true);

      const data = JSON.parse(result.output);
      assert.strictEqual(data.loopId, loopId);
      assert.strictEqual(data.task, 'Test task');
      assert.strictEqual(data.status, 'running');
    });
  });

  describe('ralph-abort', () => {
    it('should show message when no loops exist', () => {
      const result = runAbort();

      assert.strictEqual(result.success, true);
      assert.match(result.output, /No Ralph loop to abort/);
    });

    it('should auto-detect single loop', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);
      const { loopId } = stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test',
        maxIterations: 10,
      });

      const result = runAbort();

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(`Ralph Loop Aborted: ${loopId}`));

      const state = stateManager.getLoopState(loopId);
      assert.strictEqual(state.status, 'aborted');
      assert.strictEqual(state.active, false);
    });

    it('should scan for ralph commits with --revert (#3062 bounded git log)', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);
      const { loopId } = stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test',
        maxIterations: 10,
      });

      const git = args => execFileSync('git', args, { cwd: TEST_DIR, encoding: 'utf8', timeout: 30_000 });
      git(['init', '-q']);
      git(['-c', 'user.name=Audit Fixture', '-c', 'user.email=audit@example.test',
        '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', `ralph: fix ${loopId}`]);
      const result = runAbort(['--revert']);

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(`Ralph Loop Aborted: ${loopId}`));
      assert.match(result.output, /Reverting changes\.\.\./);
      assert.match(result.output, /Found 1 ralph commits for this loop/);
      assert.doesNotMatch(result.output, /No ralph commits found to revert/);
    });

    it('should require --loop-id when multiple loops exist', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.createLoop({
        task: 'Task 2',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runAbort();

      assert.strictEqual(result.success, false);
      assert.match(result.error, /Multiple Ralph loops active \(2\)/);
      assert.match(result.error, /Specify --loop-id/);
    });

    it('should abort specific loop with --loop-id', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId: loop1 } = stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      const { loopId: loop2 } = stateManager.createLoop({
        task: 'Task 2',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runAbort(['--loop-id', loop1]);

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(`Ralph Loop Aborted: ${loop1}`));

      // Verify loop1 is aborted
      const state1 = stateManager.getLoopState(loop1);
      assert.strictEqual(state1.status, 'aborted');

      // Verify loop2 is still running
      const state2 = stateManager.getLoopState(loop2);
      assert.strictEqual(state2.status, 'running');
    });

    it('should error on invalid loop ID', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      const result = runAbort(['--loop-id', 'nonexistent-loop']);

      assert.strictEqual(result.success, false);
      assert.match(result.error, /Loop not found/);
    });
  });

  registerResumeCases(runResume, TEST_DIR);

  describe('backward compatibility', () => {
    it('should maintain single-loop behavior when only one loop exists', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId } = stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test',
        maxIterations: 10,
      });

      // All commands should work without --loop-id
      const statusResult = runStatus();
      assert.strictEqual(statusResult.success, true);
      assert.match(statusResult.output, new RegExp(loopId));

      const resumeResult = runResume();
      assert.strictEqual(resumeResult.success, true);

      const abortResult = runAbort();
      assert.strictEqual(abortResult.success, true);
    });
  });
});
