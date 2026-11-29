// Verify actual browser-control adapter callbacks, project resolution and offline fallbacks.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixturePage } from '../../fixtures/ux-live-verify/playwright-page.mjs';
import { AXE_CDN, WCAG_TAGS, scanAxe } from '../../../agentic/code/addons/browser-control/scripts/ux-axe.mjs';
import { walkKeyboard } from '../../../agentic/code/addons/browser-control/scripts/ux-keyboard.mjs';
import { headlessDriver, playwrightDriver } from '../../../agentic/code/addons/browser-control/scripts/ux-playwright-driver.mjs';
import { verifyLivePage } from '../../../agentic/code/addons/browser-control/scripts/ux-live-verify.mjs';

const temporary = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function project() {
  const dir = await mkdtemp(join(tmpdir(), 'aiwg-ux-browser-'));
  temporary.push(dir);
  await writeFile(join(dir, 'package.json'), '{}');
  return dir;
}
async function installFixture(root, name, source, main = 'index.cjs') {
  const dir = join(root, 'node_modules', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.0-fixture', main }));
  await writeFile(join(dir, main), source);
}
const fakeAxe = `globalThis.axe = { run: async (document, options) => {
  globalThis.scannedTags = options.runOnly.values;
  if (document.controls.length !== 2) throw new Error('wrong fixture');
  return { violations: [], incomplete: [] };
} };`;

describe('project-first axe strategy', () => {
  it('loads installed project bytes and requests every WCAG tag without network', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', fakeAxe, 'axe.min.js');
    const page = await fixturePage();
    const scan = await scanAxe(page, { projectRoot, allowNetworkAxe: true });
    expect(scan).toMatchObject({ status: 'scanned', source: 'project axe-core 0.0.0-fixture', violations: [], incomplete: [] });
    expect(Array.from(page.realm.scannedTags)).toEqual(WCAG_TAGS);
    expect(page.scripts).toEqual([{ content: fakeAxe }]);
  });

  it('returns tree evidence when axe is absent, without a network attempt', async () => {
    const page = await fixturePage();
    const scan = await scanAxe(page, { projectRoot: await project() });
    expect(scan).toMatchObject({ status: 'incomplete', source: 'accessibility-tree fallback' });
    expect(scan.tree).toContain('button Save');
    expect(page.scripts).toEqual([]);
  });

  it('attempts only the pinned URL when network fallback was explicitly enabled', async () => {
    const page = await fixturePage();
    const scan = await scanAxe(page, { projectRoot: await project(), allowNetworkAxe: true });
    expect(page.scripts).toEqual([{ url: AXE_CDN }]);
    expect(AXE_CDN).toContain('/4.10.2/');
    expect(scan.status).toBe('incomplete');
  });

  it('falls back to the tree under CSP, never treating a blocked scan as pass', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', fakeAxe, 'axe.min.js');
    const page = await fixturePage();
    page.addScriptTag = vi.fn(async () => { throw new Error('CSP refused injection'); });
    const scan = await scanAxe(page, { projectRoot });
    expect(scan.status).toBe('incomplete');
    expect(scan.reason).toContain('CSP');
    expect(page.addScriptTag).toHaveBeenCalledOnce();
  });

  it('uses a successful pinned CDN fallback after local injection fails (synthetic, no fetch)', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', fakeAxe, 'axe.min.js');
    const page = await fixturePage();
    const inject = page.addScriptTag;
    page.addScriptTag = vi.fn(async script => {
      if (script.content) throw new Error('local injection blocked');
      return inject({ content: fakeAxe });
    });
    const scan = await scanAxe(page, { projectRoot, allowNetworkAxe: true });
    expect(scan).toMatchObject({ status: 'scanned', source: 'CDN axe-core 4.10.2 (network)' });
    expect(page.addScriptTag.mock.calls.map(([script]) => script.url)).toEqual([undefined, AXE_CDN]);
  });

  it('retains violation severity, counts, targets and unresolved manual checks', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', `globalThis.axe = {run: async () => ({
      violations: [{id:'label', impact:'serious', help:'Name it', nodes:[{target:['input']}]}],
      incomplete: [{id:'contrast', impact:'moderate', help:'Review it', nodes:[]}]
    })}`, 'axe.min.js');
    const scan = await scanAxe(await fixturePage(), { projectRoot });
    expect(scan.violations).toEqual([{ id: 'label', impact: 'serious', help: 'Name it', nodes: 1, targets: [['input']] }]);
    expect(scan.incomplete[0].id).toBe('contrast');
  });

  it('propagates a scan runtime error instead of fabricating zero violations', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', 'globalThis.axe = {};', 'axe.min.js');
    await expect(scanAxe(await fixturePage(), { projectRoot })).rejects.toThrow('did not load');
  });
});

describe('browser-control Playwright/headless adapter', () => {
  it('runs the local HTML fixture through the real adapter and live runner offline', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'axe-core', fakeAxe, 'axe.min.js');
    const page = await fixturePage();
    const inspect = async () => ({ status: 'pass', details: 'Synthetic reviewer observed local fixture evidence' });
    const result = await verifyLivePage({ driver: playwrightDriver({ page, mode: 'synthetic Playwright' }),
      url: 'http://localhost:5173/', outputDir: projectRoot, projectRoot,
      authorize: async () => true, audit: async () => {},
      inspectScreenshot: inspect, inspectKeyboard: inspect, inspectMotion: inspect });
    expect(result.status).toBe('passed');
    expect(result.keyboard.controls.map(control => control.name)).toEqual(['INPUT', 'Save']);
    expect(page.closed).toBe(true);
  });

  it('walks Tab and supplied reverse/Escape flows, detecting a bounded incomplete walk', async () => {
    const page = await fixturePage();
    const walk = await walkKeyboard(page, [{ name: 'dialog', keys: ['Shift+Tab', 'Escape'] }]);
    expect(walk.unreachable).toEqual([]);
    expect(walk.trace.at(-1)).toMatchObject({ key: 'Escape', flow: 'dialog' });
    expect(page.keys).toContain('Shift+Tab');
    const bounded = await walkKeyboard(await fixturePage(), [], 1);
    expect(bounded.exhausted).toBe(true);
    expect(bounded.trace.map(step => step.key)).toEqual(['Tab', 'Shift+Tab', 'Escape']);
  });

  it('records unreachable controls when keyboard events never move focus', async () => {
    const page = await fixturePage();
    page.keyboard.press = async () => {};
    const walk = await walkKeyboard(page, [], 3);
    expect(walk.exhausted).toBe(true);
    expect(walk.unreachable).toEqual(['INPUT', 'Save']);
  });

  it('tracks the focused child separately from its focusable container', async () => {
    const page = await fixturePage();
    const controls = page.realm.document.controls;
    controls[0].contains = element => element === controls[1];
    expect((await walkKeyboard(page)).unreachable).toEqual([]);
  });

  it('captures both console and uncaught errors before load and removes listeners on close', async () => {
    const page = await fixturePage();
    const driver = playwrightDriver({ page });
    page.emit('console', { type: () => 'log', text: () => 'ignore' });
    page.emit('console', { type: () => 'error', text: () => 'render failed' });
    page.emit('pageerror', new Error('uncaught'));
    expect(await driver.consoleErrors()).toEqual(['render failed', 'uncaught']);
    await driver.close();
    expect(page.listenerCount('console')).toBe(0);
    expect(page.listenerCount('pageerror')).toBe(0);
  });

  it('fails clearly when no driver, project library or headless browser is available', async () => {
    expect(() => playwrightDriver({})).toThrow('No browser driver available');
    const projectRoot = await project();
    await expect(headlessDriver({ projectRoot })).rejects.toThrow('project Playwright is not installed');
    await installFixture(projectRoot, 'playwright', 'exports.chromium={launch:async()=>{throw Error("missing browser")}}');
    await expect(headlessDriver({ projectRoot })).rejects.toThrow('headless browser launch failed');
  });

  it('uses the project playwright-core headless fallback and closes the owned browser', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'playwright-core', `exports.chromium={launch:async options=>{
      exports.options=options; return {newPage:async()=>({on(){},off(){}}),close:async()=>{exports.closed=true}};
    }};`);
    const driver = await headlessDriver({ projectRoot });
    expect(driver.mode).toBe('headless');
    await driver.close();
    const fixture = createRequire(join(projectRoot, 'package.json'))('playwright-core');
    expect(fixture.options).toEqual({ headless: true, channel: 'chrome', timeout: 30_000 });
    expect(fixture.closed).toBe(true);
  });

  it('cleans up a launched browser when page creation fails', async () => {
    const projectRoot = await project();
    await installFixture(projectRoot, 'playwright', `exports.chromium={launch:async()=>({
      newPage:async()=>{throw Error('page failed')},close:async()=>{exports.closed=true}
    })};`);
    await expect(headlessDriver({ projectRoot })).rejects.toThrow('headless browser launch failed');
    expect(createRequire(join(projectRoot, 'package.json'))('playwright').closed).toBe(true);
  });
});
