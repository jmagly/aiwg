/**
 * Wiring contract for the direct-worker dispatch opt-in next-step line in
 * `aiwg doctor --probe-workers` (#3050 item 6).
 *
 * `tools/cli/doctor.mjs` has top-level await and host probes, so this inspects
 * its source and executes the parsed offer block with injected boundaries. The
 * actual decision/rendering logic (`evaluateWorkerDispatchOffer`,
 * `workerDispatchOfferHint`) is covered directly by
 * `test/unit/models/worker-dispatch-offer.test.ts`.
 *
 * @source @tools/cli/doctor.mjs
 * @implements #3050
 */

import { describe, it, expect, vi } from 'vitest';
import ts from 'typescript';
import { evaluateWorkerDispatchOffer, workerDispatchOfferHint } from '../../../src/models/worker-dispatch-offer.js';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const DOCTOR_SCRIPT = resolve(__dirname, '../../../tools/cli/doctor.mjs');
const content = readFileSync(DOCTOR_SCRIPT, 'utf-8');

// Execute the shipped offer block with only its import/output boundaries injected.
// The rest of doctor has unrelated host probes; the shared decision and renderer
// remain real, and this block is selected from parsed code rather than copied.
function offerBlock() {
  const source = ts.createSourceFile(DOCTOR_SCRIPT, content, ts.ScriptTarget.Latest, true);
  const marker = content.indexOf('#3050: direct-worker dispatch opt-in next step');
  let block: ts.IfStatement | undefined;
  const visit = (node: ts.Node) => {
    if (!block && ts.isIfStatement(node) && node.getStart(source) > marker
      && node.expression.getText(source) === 'probeWorkers') block = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(marker).toBeGreaterThan(0);
  expect(block).toBeDefined();
  const code = block!.getText(source).replaceAll('import.meta.url', JSON.stringify(DOCTOR_SCRIPT));
  return new Function('probeWorkers', 'workerSectionsConfig', 'workerSectionsConfigFailed', 'importImpl', 'check',
    `return (async () => { ${code} })();`);
}

describe('doctor: direct-worker dispatch opt-in next step (#3050)', () => {
  it.each([false, true])('renders an eligible offer only on explicit probes (probeWorkers=%s)', async probe => {
    const config = { parallelism: { worker_dispatch: false } };
    const detect = vi.fn(() => ['codex', 'muse']);
    const load = vi.fn(async () => ({ detectInstalledWorkerClis: detect, evaluateWorkerDispatchOffer, workerDispatchOfferHint }));
    const check = vi.fn();
    await offerBlock()(probe, config, false, load, check);
    if (probe) {
      expect(load).toHaveBeenCalledWith(DOCTOR_SCRIPT, 'models/worker-dispatch-offer.js');
      expect(detect).toHaveBeenCalledTimes(1);
      expect(check.mock.calls).toEqual([['Direct Worker Dispatch Offer', 'info', workerDispatchOfferHint(['codex', 'muse'])]]);
    } else {
      expect(load).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
    }
  });

  it.each([
    { parallelism: { worker_dispatch: true } },
    { setup: { worker_dispatch_offer: 'declined' } },
  ])('honors existing dispatch and decline preferences: %j', async config => {
    const check = vi.fn();
    await offerBlock()(true, config, false, async () => ({
      detectInstalledWorkerClis: () => ['codex', 'muse'], evaluateWorkerDispatchOffer, workerDispatchOfferHint,
    }), check);
    expect(check).not.toHaveBeenCalled();
  });

  it('contains helper failures and avoids imports when the shared config failed', async () => {
    const load = vi.fn(async () => { throw new Error('synthetic offer failure'); });
    const check = vi.fn();
    await expect(offerBlock()(true, {}, false, load, check)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    load.mockClear();
    await expect(offerBlock()(true, null, true, load, check)).resolves.toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it('imports the shared offer helper', () => {
    expect(content).toContain("models/worker-dispatch-offer.js");
    expect(content).toContain('evaluateWorkerDispatchOffer');
    expect(content).toContain('workerDispatchOfferHint');
    expect(content).toContain('detectInstalledWorkerClis');
  });

  it('gates the offer check behind --probe-workers, never an implicit plain run', () => {
    const marker = content.indexOf('#3050: direct-worker dispatch opt-in next step');
    expect(marker).toBeGreaterThan(0);
    const nearby = content.slice(marker, marker + 800);
    expect(nearby).toMatch(/if \(probeWorkers\) \{/);
  });

  it('reuses the shared config read instead of reading aiwg.config again', () => {
    const marker = content.indexOf('#3050: direct-worker dispatch opt-in next step');
    const nearby = content.slice(marker, marker + 800);
    expect(nearby).toContain('workerSectionsConfig');
    expect(nearby).not.toContain('readAiwgConfig(');
  });

  it('is non-fatal: a failure in the offer check never throws past its own try/catch', () => {
    const marker = content.indexOf('#3050: direct-worker dispatch opt-in next step');
    const nearby = content.slice(marker, marker + 1200);
    expect(nearby).toContain('try {');
    expect(nearby).toContain('catch {');
    expect(nearby).toContain('informational nudge, never a diagnostic gate');
  });
});
