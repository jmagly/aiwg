import { writingFailure } from './writing-errors.js';
// Render read-only campaign checks for the existing writing CLI entry point.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { analyzeBatchSameness, renderBatchSameness } from './batch-sameness.js';
import { checkCampaignSize } from './campaign-patterns.js';
import { diagnoseWritingBatch, diagnoseWritingBatchAssisted } from './contextual-diagnostics.js';

export async function campaignReport(cwd: string, args: string[]): Promise<string> {
  const files = new Set<string>();
  const json = args.includes('--json');
  const inputs = args.filter(a => !['--cross', '--structure', '--json', '--arcs'].includes(a));
  if (!inputs.length || inputs.some(a => a.startsWith('-'))) throw writingFailure('campaign-inputs-required', 'campaign.inputs', 'Expected campaign files or directories');
  const visit = async (file: string): Promise<void> => {
    try {
      const entries = await readdir(file, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isDirectory() || (entry.isFile() && /\.md$/i.test(entry.name))) await visit(path.join(file, entry.name));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
      files.add(file);
      checkCampaignSize(files.size);
    }
  };
  for (const input of inputs) await visit(path.resolve(cwd, input));
  const documents = await Promise.all([...files].sort().map(async id => ({ id, content: await readFile(id, 'utf8') })));
  const options = { cross: args.includes('--cross'), structure: args.includes('--structure') };
  const results = options.cross ? await diagnoseWritingBatchAssisted(documents, options, { cwd }) : diagnoseWritingBatch(documents, options);
  const batch = options.cross ? analyzeBatchSameness(documents, { arcs: args.includes('--arcs') }) : null;
  if (json && batch) return JSON.stringify(Object.fromEntries(batch.documents.map(d => [d.documentId, { ...results.get(d.documentId),
    batchSameness: batch.summary, documentSameness: d, arcSummary: batch.arcSummary } ])), null, 2);
  if (json) return JSON.stringify(Object.fromEntries(results), null, 2);
  const lines: string[] = [];
  for (const d of documents) for (const f of results.get(d.id)!.diagnostics) {
    const line = d.content.slice(0, f.start).split('\n').length;
    const assisted = f.confidence.kind === 'heuristic' && f.confidence.level === 'low' ? ' (low confidence)' : f.confidence.kind === 'model-assisted' ? ` (model-assisted; confidence ${f.confidence.value})` : '';
    lines.push(`${d.id}:${line}:${f.start - d.content.lastIndexOf('\n', f.start - 1)} [${f.tier ?? 'check'}] ${f.ruleId}${assisted}: ${f.suggestion}`);
  }
  return [...(lines.length ? lines : ['No editorial pattern findings in this campaign.']), ...(batch ? renderBatchSameness(batch) : [])].join('\n');
}
