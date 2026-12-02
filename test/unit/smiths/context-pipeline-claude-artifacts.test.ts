import { mkdtemp } from '../../helpers/temp-dir.js';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildClaudeHookBlock, ensureClaudeMdHook } from '../../../src/smiths/context-pipeline/claude-hook.js';
import { CLAUDE_ARTIFACT_DESTINATIONS } from '../../../src/artifacts/output-policy.js';

describe('Claude destination bootstrap (#2634)', () => {
  it('registers both destinations and keeps the kernel rule as the single policy authority', async () => {
    const project = await mkdtemp(join(tmpdir(), 'claude-artifacts-hook-'));
    await writeFile(join(project, 'CLAUDE.md'), '# Operator instructions\n');
    await ensureClaudeMdHook(project);
    const block = await readFile(join(project, 'CLAUDE.md'), 'utf8');
    for (const destination of CLAUDE_ARTIFACT_DESTINATIONS) expect(block).toContain('`' + destination + '`');
    expect(block).toContain('aiwg show rule artifact-output-policy');
    expect(block).toContain('subject to that policy and adapter availability');
    expect(block).toContain('# Operator instructions');
    expect(block).not.toContain('claude-desktop.doc');
    expect(block).not.toMatch(/^\s*@\S*aiwg\.config/m);
    expect((await ensureClaudeMdHook(project)).action).toBe('unchanged');
    // Config changes do not create a second, stale policy snapshot in the bootstrap.
    expect(buildClaudeHookBlock({ provider_native: 'disabled' })).toBe(buildClaudeHookBlock());
  });
});
