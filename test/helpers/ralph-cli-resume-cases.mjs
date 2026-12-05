// Resume cases shared with the Ralph CLI multi-loop suite.
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { MultiLoopStateManager } from '../../tools/ralph/state-manager-sync.mjs';

export function registerResumeCases(runResume, TEST_DIR) {
  describe('ralph-resume', () => {
    it('should show message when no loops exist', () => {
      const result = runResume();

      assert.strictEqual(result.success, true);
      assert.match(result.output, /No Ralph loop to resume/);
    });

    it('should auto-detect single loop', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);
      const { loopId } = stateManager.createLoop({
        task: 'Fix tests',
        completion: 'npm test',
        maxIterations: 10,
      });

      // Pause the loop
      stateManager.updateLoopState(loopId, { active: false, status: 'paused' });

      const result = runResume();

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(`Resuming Ralph Loop: ${loopId}`));

      const state = stateManager.getLoopState(loopId);
      assert.strictEqual(state.status, 'running');
      assert.strictEqual(state.active, true);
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

      const result = runResume();

      assert.strictEqual(result.success, false);
      assert.match(result.error, /Multiple Ralph loops available \(2\)/);
      assert.match(result.error, /Specify --loop-id/);
    });

    it('should resume specific loop with --loop-id', () => {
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

      // Pause loop1
      stateManager.updateLoopState(loop1, { active: false, status: 'paused' });

      const result = runResume(['--loop-id', loop1]);

      assert.strictEqual(result.success, true);
      assert.match(result.output, new RegExp(`Resuming Ralph Loop: ${loop1}`));

      const state = stateManager.getLoopState(loop1);
      assert.strictEqual(state.status, 'running');
      assert.strictEqual(state.active, true);
    });

    it('should support --max-iterations override', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId } = stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.updateLoopState(loopId, { active: false, status: 'paused' });

      const result = runResume(['--loop-id', loopId, '--max-iterations', '20']);

      assert.strictEqual(result.success, true);

      const state = stateManager.getLoopState(loopId);
      assert.strictEqual(state.maxIterations, 20);
    });

    it('should not resume completed loops', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId } = stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.updateLoopState(loopId, { status: 'success', active: false });

      const result = runResume(['--loop-id', loopId]);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /completed successfully/);
    });

    it('should not resume aborted loops', () => {
      const stateManager = new MultiLoopStateManager(TEST_DIR);

      const { loopId } = stateManager.createLoop({
        task: 'Task 1',
        completion: 'done',
        maxIterations: 10,
      });

      stateManager.updateLoopState(loopId, { status: 'aborted', active: false });

      const result = runResume(['--loop-id', loopId]);

      assert.strictEqual(result.success, true);
      assert.match(result.output, /was aborted/);
    });
  });

}
