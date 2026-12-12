// V8 coverage that stays correct when one file is loaded two ways (#4960).
//
// Vitest wraps and transforms the modules it loads. A module reached through a
// native import keeps its original text. V8 reports both under one URL, and the
// stock provider merges their byte ranges before mapping them to source lines,
// so covered lines can read as uncovered depending on which test ends first.
// Native copies get their own URL here, are mapped against the original text,
// and are added to the same file only after mapping.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import v8 from '@vitest/coverage-v8';

const NATIVE = '?aiwg-native-copy';

const sourceText = url => {
  try { return readFileSync(fileURLToPath(url), 'utf8'); } catch { return null; }
};

/** Separate native copies. A copy whose text is neither form cannot be mapped, so it is dropped. */
export function separateNativeCopies(entries, readSource = sourceText) {
  const seen = new Map();
  for (const { url } of entries) seen.set(url, (seen.get(url) ?? 0) + 1);
  return entries.flatMap(entry => {
    if (entry.startOffset && seen.get(entry.url) === 1) return [entry];
    const end = Math.max(...entry.functions.flatMap(fn => fn.ranges.map(range => range.endOffset)));
    if (readSource(entry.url)?.length === end) return [{ ...entry, url: `${entry.url}${NATIVE}`, startOffset: 0 }];
    return entry.startOffset ? [entry] : [];
  });
}

export default {
  ...v8,
  async takeCoverage(options) {
    const coverage = await v8.takeCoverage(options);
    return { ...coverage, result: separateNativeCopies(coverage.result) };
  },
  async getProvider() {
    const { V8CoverageProvider } = await import('@vitest/coverage-v8/dist/provider.js');
    return new class extends V8CoverageProvider {
      // Vitest passes this name to its workers. Anything but 'custom' loads the stock module there.
      name = 'custom';
      async getSources(url, ...rest) {
        return url.endsWith(NATIVE) ? { code: sourceText(url) ?? '' } : super.getSources(url, ...rest);
      }
      async remapCoverage(url, ...rest) {
        return super.remapCoverage(url.endsWith(NATIVE) ? url.slice(0, -NATIVE.length) : url, ...rest);
      }
    }();
  },
};
