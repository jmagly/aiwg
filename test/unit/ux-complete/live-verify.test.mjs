// Exercise the browser-control live runner with an offline local page and explicit reviews.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureDriver } from '../../fixtures/ux-live-verify/browser.mjs';
import { verifyLivePage } from '../../../agentic/code/addons/browser-control/scripts/ux-live-verify.mjs';

const temporary = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function setup() {
  const outputDir = await mkdtemp(join(tmpdir(), 'aiwg-ux-live-'));
  temporary.push(outputDir);
  return { driver: await fixtureDriver(), url: 'http://localhost:5173/profile?token=private',
    projectRoot: outputDir, outputDir,
    authorize: vi.fn(async () => true), audit: vi.fn(async () => {}),
    inspectScreenshot: vi.fn(async () => ({ status: 'pass', details: 'Synthetic review: controls fit viewport' })),
    inspectKeyboard: vi.fn(async () => ({ status: 'pass', details: 'Synthetic review: focus/order, Escape and no traps' })),
    inspectMotion: vi.fn(async () => ({ status: 'pass', details: 'Synthetic review: no animations' })),
  };
}

describe('UX live verification through browser-control', () => {
  it('runs the local fixture at all widths, requires inspection and writes the stage/index contract', async () => {
    const options = await setup();
    const result = await verifyLivePage(options);
    expect(options.driver.html).toContain('Offline UX fixture');
    expect(options.driver.calls.filter(([name]) => name === 'resize').map(([, width]) => width)).toEqual([375, 768, 1280]);
    expect(options.inspectScreenshot.mock.calls.map(([shot]) => shot.width)).toEqual([375, 768, 1280]);
    expect(options.driver.calls.at(-1)).toEqual(['close']);
    expect(result).toMatchObject({ status: 'passed', blocking: [], driver: 'synthetic browser-control' });
    expect(result.keyboard.trace).toHaveLength(2);
    const markdown = await readFile(join(options.outputDir, 'live-verify.md'), 'utf8');
    expect(markdown).toMatch(/^Blocking: none$/m);
    expect(markdown.match(/^Blocking:/gm)).toHaveLength(1);
    expect(markdown).not.toContain('token=');
    expect(options.audit.mock.calls.every(([event]) => event.origin === 'http://localhost:5173')).toBe(true);
    expect(options.driver.calls.find(([name]) => name === 'axe')[1].allowNetworkAxe).toBe(false);
  });

  it.each(['critical', 'serious'])('feeds %s axe violations into the Blocking line', async impact => {
    const options = await setup();
    options.driver.axe = async () => ({ status: 'scanned', source: 'fixture',
      violations: [{ id: 'label', impact, nodes: 1, targets: ['input'] }], incomplete: [] });
    const result = await verifyLivePage(options);
    expect(result.status).toBe('failed');
    expect(result.checks.find(check => check.name === 'axe-core WCAG 2.2 AA').details).toContain(`${impact} 1`);
    expect(await readFile(join(options.outputDir, 'live-verify.md'), 'utf8')).toMatch(new RegExp(`^Blocking: .*${impact} label`, 'm'));
  });

  it('keeps moderate findings as nonblocking evidence', async () => {
    const options = await setup();
    options.driver.axe = async () => ({ status: 'scanned', source: 'fixture',
      violations: [{ id: 'contrast', impact: 'moderate' }], incomplete: [] });
    const result = await verifyLivePage(options);
    expect(result.status).toBe('passed');
    expect(result.axe.violations).toHaveLength(1);
  });

  it.each(['keyboard trap', 'unreachable control', 'layout break'])('blocks handoff for %s', async failure => {
    const options = await setup();
    if (failure === 'keyboard trap') options.inspectKeyboard = async () => ({ status: 'fail', details: failure });
    if (failure === 'unreachable control') {
      const walk = options.driver.keyboard;
      options.driver.keyboard = async () => ({ ...await walk([]), unreachable: ['Save'] });
    }
    if (failure === 'layout break') options.inspectScreenshot = async () => ({ status: 'fail', details: failure });
    const result = await verifyLivePage(options);
    expect(result.status).toBe('failed');
    expect(result.blocking.join('; ')).toContain(failure);
  });

  it('blocks horizontal overflow even when the reviewer returns pass', async () => {
    const options = await setup();
    const capture = options.driver.screenshot;
    options.driver.screenshot = async file => ({ ...await capture(file), overflow: true });
    expect((await verifyLivePage(options)).blocking.join('; ')).toContain('horizontal overflow');
  });

  it.each(['inspectScreenshot', 'inspectKeyboard', 'inspectMotion'])('never passes with missing %s', async name => {
    const options = await setup();
    delete options[name];
    expect((await verifyLivePage(options)).status).toBe('incomplete');
  });

  it('reports no driver as incomplete with clear remediation and a non-none Blocking line', async () => {
    const options = await setup();
    delete options.driver;
    const result = await verifyLivePage(options);
    expect(result.status).toBe('incomplete');
    expect(result.blocking.join()).toContain('No browser driver available');
    expect(result.blocking.join()).toContain('browser-setup');
    expect(await readFile(join(options.outputDir, 'live-verify.md'), 'utf8')).not.toMatch(/^Blocking: none$/m);
  });

  it.each(['fallback', 'manual axe review', 'unknown axe severity', 'exhausted keyboard', 'invalid keyboard', 'no motion emulation', 'no console capture'])('keeps %s incomplete', async edge => {
    const options = await setup();
    if (edge === 'fallback') options.driver.axe = async () => ({ status: 'incomplete', tree: 'button Save', reason: 'CSP blocked axe' });
    if (edge === 'manual axe review') options.driver.axe = async () => ({ status: 'scanned', source: 'fixture', violations: [], incomplete: [{ id: 'contrast' }] });
    if (edge === 'unknown axe severity') options.driver.axe = async () => ({ status: 'scanned', source: 'fixture', violations: [{ id: 'unknown', impact: null }], incomplete: [] });
    if (edge === 'exhausted keyboard') {
      const walk = options.driver.keyboard;
      options.driver.keyboard = async () => ({ ...await walk([]), exhausted: true });
    }
    if (edge === 'invalid keyboard') options.driver.keyboard = async () => ({});
    if (edge === 'no motion emulation') options.driver.reducedMotion = async () => ({ matches: false });
    if (edge === 'no console capture') options.driver.consoleErrors = async () => null;
    expect((await verifyLivePage(options)).status).toBe('incomplete');
  });

  it.each(['console error', 'ignored reduced motion'])('fails %s', async edge => {
    const options = await setup();
    if (edge === 'console error') options.driver.consoleErrors = async () => ['Failed http://localhost:5173/private?token=secret'];
    else options.inspectMotion = async () => ({ status: 'fail', details: 'ignored reduced motion' });
    const result = await verifyLivePage(options);
    expect(result.status).toBe('failed');
    expect(JSON.stringify(result)).not.toContain('token=');
  });

  it('never navigates on denied authorization and audits the denial', async () => {
    const options = await setup();
    options.authorize.mockResolvedValue(false);
    const result = await verifyLivePage(options);
    expect(result.status).toBe('incomplete');
    expect(options.driver.calls).toEqual([['close']]);
    expect(options.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied' }));
  });

  it.each(['authorize', 'audit'])('requires browser-control %s hooks', async name => {
    const options = await setup();
    delete options[name];
    expect((await verifyLivePage(options)).status).toBe('incomplete');
    expect(options.driver.calls).toEqual([['close']]);
  });

  it('bounds an unconnected driver, closes it, and preserves an incomplete report', async () => {
    const options = await setup();
    options.driver.navigate = () => new Promise(() => {});
    const result = await verifyLivePage({ ...options, operationTimeoutMs: 10 });
    expect(result.status).toBe('incomplete');
    expect(options.driver.calls.at(-1)).toEqual(['close']);
  });

  it('records driver, empty screenshot, audit and cleanup failures without publishing a pass', async () => {
    for (const edge of ['driver', 'empty', 'audit', 'cleanup']) {
      const options = await setup();
      if (edge === 'driver') options.driver.navigate = async () => { throw new Error('failed http://secret/?token=private'); };
      if (edge === 'empty') options.driver.screenshot = async () => ({});
      if (edge === 'audit') options.audit.mockRejectedValue(new Error('audit unavailable'));
      if (edge === 'cleanup') options.driver.close = async () => { throw new Error('close failed'); };
      const result = await verifyLivePage(options);
      expect(result.status, edge).toBe('incomplete');
      expect(JSON.stringify(result)).not.toContain('token=');
    }
  });

  it('passes named keyboard flows to the driver', async () => {
    const options = await setup();
    const flows = [{ name: 'dialog', keys: ['Tab', 'Enter', 'Escape', 'Shift+Tab'] }];
    await verifyLivePage({ ...options, flows });
    expect(options.driver.calls).toContainEqual(['keyboard', flows]);
  });

  it('rejects a stale screenshot from an earlier run and invalid screenshot bytes', async () => {
    for (const stale of [true, false]) {
      const options = await setup();
      await mkdir(join(options.outputDir, 'shots'));
      if (stale) await options.driver.screenshot(join(options.outputDir, 'shots/375.png'));
      options.driver.screenshot = async file => {
        if (!stale) await writeFile(file, 'not an image');
        return { file, overflow: false };
      };
      const result = await verifyLivePage(options);
      expect(result.status).toBe('incomplete');
      expect(options.inspectScreenshot).not.toHaveBeenCalled();
    }
  });

  it.each(['invalid URL', 'file:///private/page.html'])('rejects %s and closes its driver', async url => {
    const options = await setup();
    const result = await verifyLivePage({ ...options, url });
    expect(result.status).toBe('incomplete');
    expect(options.driver.calls).toEqual([['close']]);
  });

  it('requires fresh authorization for operations after navigation', async () => {
    const options = await setup();
    options.authorize.mockImplementation(async ({ action }) => action !== 'keyboard');
    expect((await verifyLivePage(options)).status).toBe('incomplete');
    expect(options.driver.calls.some(([name]) => name === 'keyboard')).toBe(false);
    expect(options.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'keyboard', outcome: 'denied' }));
  });
});
