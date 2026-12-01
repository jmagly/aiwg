// Openly author the #4612 dataset and content bindings; never execute the flow or score a case.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { authorCorpusCase } from './src/corpus-cases.ts';
import { corpusSplit } from './src/corpus-bindings.ts';
import { digest, hash } from './src/pilot-files.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const datasetDir = 'tools/eval/datasets/corpus-snapshot';
await mkdir(path.join(root, datasetDir), { recursive: true });
const cases = [];
const shapes = ['empty', 'chain', 'star', 'ring', 'complete', 'pairs'];
for (let index = 0; index < 24; index++) {
  const id = `corpus-${String(index + 1).padStart(2, '0')}`;
  const fixture = authorCorpusCase({ id, size: index + 1, shape: shapes[index % shapes.length],
    offset: 1000 + index * 100, previous: index % 3 !== 0,
    missingSidecars: index % 12 === 0, legacyPdfs: index % 4 === 0 });
  const ref = `${datasetDir}/${id}.json`;
  const bytes = Buffer.from(JSON.stringify(fixture, null, 2) + '\n');
  await writeFile(path.join(root, ref), bytes);
  cases.push({ id, group: id, split: '', source: { ref, digest: hash(bytes) } });
}
const dev = new Set(corpusSplit(cases.map(c => c.id)).slice(0, Math.floor(0.4 * cases.length)));
for (const item of cases) item.split = dev.has(item.id) ? 'dev' : 'held-out';
const refs = [
  'test/unit/tools/eval-corpus.test.ts',
  'tools/eval/corpus-author.mjs', 'tools/eval/src/runner.ts',
  'tools/eval/src/corpus-cases.ts', 'tools/eval/src/corpus-checks.ts',
  'tools/eval/src/corpus-flow.ts', 'tools/eval/src/corpus-worker.ts',
  'tools/eval/src/corpus-adapter.ts', 'tools/eval/src/corpus-bindings.ts',
  'tools/eval/src/pilot-files.ts', 'tools/eval/src/contracts.ts',
  'tools/eval/src/models/types.ts', 'tools/eval/datasets/contracts.v1.schema.json',
  'src/artifacts/corpus-views/build.ts', 'src/artifacts/corpus-views/ref-parser.ts',
  'src/artifacts/corpus-views/taxonomies.ts', 'src/artifacts/corpus-tools/snapshot.ts',
  'src/artifacts/corpus-tools/source-types.ts', 'src/artifacts/corpus-tools/sidecar-lint.ts',
  'src/artifacts/corpus-tools/integrity-scan.ts', 'src/artifacts/corpus-tools/ref-files.ts',
  'src/research/identity.ts', 'src/config/aiwg-config.ts',
  'src/config/project-artifacts.ts', 'src/config/project-artifacts-runtime.mjs',
  'package-lock.json', 'tools/eval/package-lock.json',
  'agentic/code/frameworks/research-complete/flows/capabilities/corpus-snapshot-resolve-corpus.yaml',
  'agentic/code/frameworks/research-complete/flows/capabilities/corpus-snapshot-compute-metrics.yaml',
  'agentic/code/frameworks/research-complete/flows/capabilities/corpus-snapshot-render-output.yaml',
  'agentic/code/frameworks/research-complete/flows/capabilities/corpus-snapshot-verify.yaml',
];
const runtimeDir = 'agentic/code/addons/composition-engine/lib';
for (const name of (await readdir(path.join(root, runtimeDir))).sort()) if (name.endsWith('.mjs')) refs.push(`${runtimeDir}/${name}`);
const pin = async ref => ({ ref, digest: hash(await readFile(path.join(root, ref))) });
const content = { dataset_id: 'corpus-snapshot-4612',
  flow: await pin('agentic/code/frameworks/research-complete/flows/corpus-snapshot.playbook.yaml'),
  sources: await Promise.all(refs.map(pin)), cases };
await writeFile(path.join(root, 'tools/eval/datasets/corpus-snapshot.json'),
  JSON.stringify({ ...content, commitment: digest(content) }, null, 2) + '\n');
console.log(`Authored ${cases.length} independent groups; ${dev.size} dev / ${cases.length - dev.size} held-out. No execution.`);
