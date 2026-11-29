// Verify the built validator works with its bundled schema in a corpus-free CLI layout.
import { describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

describe('T-OG-04 bundled MAST validation without the agent corpus', () => {
  it('ships the canonical schema bytes and validates labels from the built module', () => {
    const root = mkdtempSync(join(tmpdir(), 'aiwg-mast-package-'));
    try {
      mkdirSync(join(root, 'serve')); mkdirSync(join(root, 'cli'));
      writeFileSync(join(root, 'package.json'), '{"name":"@aiwg/cli","type":"module"}');
      symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
      for (const source of ['serve/failure-modes.js', 'serve/mast-failure-modes.v1.schema.json', 'cli/find-package-root.js']) {
        cpSync(join('dist/src', source), join(root, source));
      }
      expect(readFileSync(join(root, 'serve/mast-failure-modes.v1.schema.json'), 'utf8')).toBe(
        readFileSync('agentic/code/addons/aiwg-utils/schemas/mast-failure-modes.v1.schema.json', 'utf8'));
      const result = spawnSync(process.execPath, ['--input-type=module', '-e',
        'import {copyFailureModes} from "./serve/failure-modes.js"; ' +
        'process.stdout.write(JSON.stringify(copyFailureModes([{id:"3.2",category:"task-verification",' +
        'evidence:"trace-1/event-2: required check omitted",labeler:"human",labelerVersion:"rubric-v1"}])));'],
      { cwd: root, encoding: 'utf8', timeout: 10_000 });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)[0].id).toBe('3.2');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
