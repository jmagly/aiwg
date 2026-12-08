import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('model live smoke gate', () => {
  it('is cost-free and disabled in normal CI', () => {
    const output = JSON.parse(execFileSync(
      process.execPath, ['tools/models/live-smoke.mjs', '--check'], { timeout: 60_000, encoding: 'utf8' },
    ));
    expect(output.live).toBe(false);
    expect(output.normalCiCostUsd).toBe(0);
    expect(output.maximumBudgetUsd).toBe(0.25);
  });

  it('refuses execution without the explicit operator gate', () => {
    const root = mkdtempSync(join(tmpdir(), 'aiwg-model-smoke-gate-'));
    const marker = join(root, 'invoked');
    const output = join(root, 'result.json');
    try {
      const result = spawnSync(process.execPath, [
        'tools/models/live-smoke.mjs',
        '--provider', 'codex',
        '--command', 'printf invoked > "$AIWG_SMOKE_TEST_MARKER"',
        '--output', output,
        '--budget-usd', '0.01',
      ], { timeout: 60_000, encoding: 'utf8', env: { ...process.env,
        AIWG_MODEL_LIVE_SMOKE: '', AIWG_SMOKE_TEST_MARKER: marker } });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Live model smoke is disabled');
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(output)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
