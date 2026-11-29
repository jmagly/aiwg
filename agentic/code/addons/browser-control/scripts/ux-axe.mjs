// Load project-owned axe first, with an explicit pinned-network fallback.
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const AXE_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export async function projectAxe(projectRoot) {
  const require = createRequire(resolve(projectRoot, 'package.json'));
  try {
    const file = require.resolve('axe-core/axe.min.js');
    const { version } = JSON.parse(await readFile(require.resolve('axe-core/package.json'), 'utf8'));
    return { content: await readFile(file, 'utf8'), source: `project axe-core ${version}` };
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

export async function scanAxe(page, { projectRoot, allowNetworkAxe = false } = {}) {
  const local = await projectAxe(projectRoot);
  const attempts = local ? [local] : [];
  if (allowNetworkAxe) attempts.push({ url: AXE_CDN, source: 'CDN axe-core 4.10.2 (network)' });
  for (const attempt of attempts) {
    try {
      await page.addScriptTag(attempt.content ? { content: attempt.content } : { url: attempt.url });
    } catch {
      // CSP or a failed load must never become a clean scan.
      continue;
    }
    const result = await page.evaluate(async tags => {
      if (!globalThis.axe?.run) throw new Error('axe-core did not load');
      const scan = await globalThis.axe.run(document, { runOnly: { type: 'tag', values: tags } });
      const summarize = rules => rules.map(rule => ({ id: rule.id, impact: rule.impact,
        help: rule.help, nodes: rule.nodes.length, targets: rule.nodes.map(node => node.target) }));
      return { violations: summarize(scan.violations), incomplete: summarize(scan.incomplete) };
    }, WCAG_TAGS);
    return { ...result, source: attempt.source, status: 'scanned' };
  }
  // A rendered semantic tree is useful evidence but is not an axe/WCAG pass.
  const tree = await page.locator('body').ariaSnapshot();
  return { status: 'incomplete', source: 'accessibility-tree fallback', tree,
    reason: attempts.length ? 'axe injection failed (CSP or load error)' : 'project axe-core missing; network fallback disabled' };
}
