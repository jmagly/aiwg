// Run UX checks through browser-control and render the stage 6 Blocking contract.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const WIDTHS = [375, 768, 1280];
const cell = value => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const reviewed = review => review && ['pass', 'fail'].includes(review.status)
  && typeof review.details === 'string' && review.details.trim().length > 0;
const bounded = async (action, timeoutMs) => {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(action), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('browser operation timed out')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
};

export function renderVerification(result) {
  return `## Live verification: ${cell(result.origin)} (${cell(result.date)})\n\nDriver: ${cell(result.driver)}\nStatus: ${result.status}\n\n`
    + '| Check | Result | Details |\n|---|---|---|\n'
    + result.checks.map(check => `| ${cell(check.name)} | ${check.status} | ${cell(check.details)} |`).join('\n')
    + `\n\nBlocking: ${result.blocking.length ? result.blocking.map(cell).join('; ') : 'none'}\n`;
}

export async function verifyLivePage({ driver, url, outputDir, projectRoot, flows = [],
  inspectScreenshot, inspectKeyboard, inspectMotion, authorize, audit, allowNetworkAxe = false,
  operationTimeoutMs = 30_000 }) {
  const result = { origin: 'unavailable', date: new Date().toISOString(), driver: driver?.mode || 'unavailable',
    status: 'incomplete', checks: [], blocking: [], evidence: [], screenshots: [] };
  const add = (name, status, details) => {
    result.checks.push({ name, status, details });
    if (status !== 'pass') result.blocking.push(`${name}: ${details}`);
  };
  const call = async (name, action) => {
    if (await authorize({ origin: result.origin, action: name, url }) !== true) {
      await audit({ action: name, origin: result.origin, outcome: 'denied' });
      throw new Error('browser-control authorization denied');
    }
    try {
      const value = await bounded(action, operationTimeoutMs);
      await audit({ action: name, origin: result.origin, outcome: 'success' });
      return value;
    } catch (error) {
      await audit({ action: name, origin: result.origin, outcome: 'error' });
      throw error;
    }
  };
  try {
    result.origin = new URL(url).origin;
    if (!driver?.mode || !['navigate', 'resize', 'screenshot', 'keyboard', 'axe', 'consoleErrors', 'reducedMotion', 'close']
      .every(method => typeof driver[method] === 'function')) {
      throw new Error('No browser driver available; use browser-setup or an installed headless Playwright browser');
    }
    if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('Serve fixtures over an authorized HTTP origin');
    if (typeof authorize !== 'function' || typeof audit !== 'function') {
      throw new Error('browser-control authorization and activity logging required');
    }
    await mkdir(join(outputDir, 'shots'), { recursive: true });
    await call('navigate', () => driver.navigate(url));
    for (const width of WIDTHS) {
      await call('resize', () => driver.resize(width));
      const file = join(outputDir, 'shots', `${width}.png`);
      await rm(file, { force: true });
      const shot = await call('screenshot', () => driver.screenshot(file));
      // A driver claim or generated filename alone is not screenshot evidence.
      const bytes = await readFile(file);
      if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
        throw new Error(`Empty screenshot or invalid PNG at ${width}`);
      }
      result.evidence.push(`shots/${width}.png`);
      const review = await inspectScreenshot?.({ ...shot, width, file });
      result.screenshots.push({ width, file: `shots/${width}.png`, review: review ?? null });
      if (shot?.overflow === true) add(`${width} layout`, 'fail', `shots/${width}.png: horizontal overflow; ${review?.details || 'visual review pending'}`);
      else if (!reviewed(review)) add(`${width} layout`, 'incomplete', 'screenshot must be opened and visually inspected');
      else add(`${width} layout`, review.status, `shots/${width}.png: ${review.details}`);
    }
    const keyboard = await call('keyboard', () => driver.keyboard(flows));
    result.keyboard = keyboard;
    const keyReview = await inspectKeyboard?.(keyboard);
    if (!Array.isArray(keyboard?.trace) || !keyboard.trace.length || !Array.isArray(keyboard?.controls)
      || !Array.isArray(keyboard?.unreachable) || typeof keyboard?.exhausted !== 'boolean') {
      add('Keyboard', 'incomplete', 'keyboard driver evidence missing');
    }
    else if (keyboard.unreachable.length) add('Keyboard', 'fail', `unreachable control: ${keyboard.unreachable.join(', ')}`);
    else if (keyboard?.exhausted || !reviewed(keyReview)) add('Keyboard', 'incomplete', 'keyboard trace requires focus/order/trap/Escape review');
    else add('Keyboard', keyReview.status, keyReview.details);

    const axe = await call('axe', () => driver.axe({ projectRoot, allowNetworkAxe }));
    result.axe = axe;
    if (axe?.status !== 'scanned' || !Array.isArray(axe.violations) || !Array.isArray(axe.incomplete)) {
      add('axe-core WCAG 2.2 AA', 'incomplete', axe?.reason || 'axe scan unavailable');
    } else {
      const severe = axe.violations.filter(rule => ['critical', 'serious'].includes(rule.impact));
      const unresolved = axe.incomplete.length || !axe.source || axe.violations.some(rule =>
        !rule.id || !['critical', 'serious', 'moderate', 'minor'].includes(rule.impact));
      const counts = ['critical', 'serious', 'moderate', 'minor'].map(impact =>
        `${impact} ${axe.violations.filter(rule => rule.impact === impact).length}`).join(', ');
      add('axe-core WCAG 2.2 AA', severe.length ? 'fail' : unresolved ? 'incomplete' : 'pass',
        `${axe.source}; ${axe.violations.length} violations (${counts}); ${axe.incomplete.length} need review`
        + (severe.length ? `; ${severe.map(rule => `${rule.impact} ${rule.id}`).join(', ')}` : ''));
    }
    const motion = await call('reducedMotion', () => driver.reducedMotion());
    result.motion = motion;
    const motionReview = await inspectMotion?.(motion);
    if (motion?.matches !== true || !reviewed(motionReview)) add('Reduced motion', 'incomplete', 'emulation and visual motion review required');
    else add('Reduced motion', motionReview.status, motionReview.details);
    const errors = await call('consoleErrors', () => driver.consoleErrors());
    if (!Array.isArray(errors)) add('Console errors', 'incomplete', 'console capture unavailable');
    else add('Console errors', errors.length ? 'fail' : 'pass', `${errors.length} errors`);
    result.consoleErrors = errors?.map(message => String(message).replace(/https?:\/\/[^\s)]+/g,
      value => { try { return new URL(value).origin; } catch { return '[redacted URL]'; } }));
  } catch (error) {
    // Tool errors can contain URLs or page data. Keep the stage report sanitized.
    const known = /^(No browser driver|browser-control authorization|Serve fixtures|Empty screenshot)/.test(error.message);
    add('Driver/evidence', 'incomplete', known ? error.message : 'browser operation failed; inspect sanitized driver diagnostics');
  } finally {
    try { if (driver?.close) await bounded(() => driver.close(), operationTimeoutMs); }
    catch { add('Cleanup', 'incomplete', 'browser session cleanup failed'); }
  }
  result.status = result.checks.some(check => check.status === 'fail') ? 'failed'
    : result.blocking.length ? 'incomplete' : 'passed';
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, 'live-verify.json'), `${JSON.stringify(result, null, 2)}\n`);
  // Dedicated section: callers merge this into 06-verify.md, replacing their prior
  // live section. Never append a second, potentially contradictory Blocking line.
  await writeFile(join(outputDir, 'live-verify.md'), renderVerification(result));
  return result;
}
