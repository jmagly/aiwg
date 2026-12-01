// Verify authored case/source commitments and the frozen algorithmic split without executing any case.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { digest, pinnedFile } from './pilot-files.js';
import { validateEvalContract } from './contracts.js';
import type { FileRef } from './pilot-types.js';
import type { CorpusCase } from './corpus-cases.js';

export interface CorpusBinding {
  id: string;
  group: string;
  split: 'dev' | 'held-out';
  source: FileRef;
}
export interface CorpusDataset {
  dataset_id: 'corpus-snapshot-4612';
  flow: FileRef;
  sources: FileRef[];
  cases: CorpusBinding[];
  commitment: string;
}

export function corpusSplit(ids: string[]): string[] {
  const key = (id: string) => createHash('sha256').update(`4592:corpus-snapshot:${id}`, 'utf8').digest('hex');
  return [...ids].sort((a, b) => key(a).localeCompare(key(b)) || a.localeCompare(b));
}

export async function loadCorpusDataset(repositoryRoot: string, manifestPath: string): Promise<CorpusDataset> {
  const dataset = JSON.parse(await readFile(manifestPath, 'utf8')) as CorpusDataset;
  const { commitment, ...content } = dataset;
  if (digest(content) !== commitment) throw new Error('Corpus dataset commitment mismatch');
  if (dataset.dataset_id !== 'corpus-snapshot-4612' || dataset.cases.length < 20
    || new Set(dataset.cases.map(c => c.id)).size !== dataset.cases.length
    || new Set(dataset.cases.map(c => c.group)).size !== dataset.cases.length) throw new Error('Corpus case groups must be independent and unique');
  const order = corpusSplit(dataset.cases.map(c => c.id));
  const dev = new Set(order.slice(0, Math.floor(order.length * 0.4)));
  for (const reference of [dataset.flow, ...dataset.sources]) await pinnedFile(repositoryRoot, reference);
  for (const binding of dataset.cases) {
    if (binding.group !== binding.id || binding.split !== (dev.has(binding.id) ? 'dev' : 'held-out')) throw new Error('Corpus split/group mismatch');
    const fixture = JSON.parse((await pinnedFile(repositoryRoot, binding.source)).toString('utf8')) as CorpusCase;
    validateEvalContract('TestCase', fixture.task);
    if (fixture.task.id !== binding.id) throw new Error('Corpus fixture identity mismatch');
    for (const file of Object.keys(fixture.files)) {
      if (path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error('Unsafe corpus input path');
    }
  }
  return dataset;
}
