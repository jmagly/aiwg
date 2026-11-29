// Adapt an already authorized browser-control Playwright page, including headless sessions.
import { scanAxe } from './ux-axe.mjs';
import { walkKeyboard } from './ux-keyboard.mjs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export function playwrightDriver({ page, mode = 'headless', close = () => page.close() }) {
  if (!page) throw new Error('No browser driver available: supply an authorized Playwright page');
  const errors = [];
  const consoleListener = message => { if (message.type() === 'error') errors.push(message.text()); };
  const errorListener = error => errors.push(error.message);
  page.on('console', consoleListener);
  page.on('pageerror', errorListener);
  return {
    mode,
    navigate: url => page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 }),
    resize: width => page.setViewportSize({ width, height: 900 }),
    screenshot: async file => {
      await page.screenshot({ path: file, fullPage: true, timeout: 30_000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      return { file, overflow };
    },
    keyboard: flows => walkKeyboard(page, flows),
    axe: options => scanAxe(page, options),
    consoleErrors: async () => [...errors],
    reducedMotion: async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      // Two rendering frames allow CSS and matchMedia listeners to react.
      return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
        matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
        animations: document.getAnimations().filter(animation => animation.playState === 'running').length,
      })))));
    },
    close: async () => {
      page.off('console', consoleListener);
      page.off('pageerror', errorListener);
      await close();
    },
  };
}

export async function headlessDriver({ projectRoot, channel = 'chrome' }) {
  const require = createRequire(resolve(projectRoot, 'package.json'));
  let playwright;
  try { playwright = require('playwright'); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    try { playwright = require('playwright-core'); }
    catch { throw new Error('No browser driver available: project Playwright is not installed'); }
  }
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true, channel, timeout: 30_000 });
    const page = await browser.newPage();
    return playwrightDriver({ page, mode: 'headless', close: () => browser.close() });
  } catch {
    await browser?.close();
    throw new Error('No browser driver available: headless browser launch failed');
  }
}
