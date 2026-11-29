// Offline discovery subprocesses for tests of unrelated doctor checks.
import { appendFileSync } from 'node:fs';

const replies = new Map([
  [JSON.stringify(['discover', 'aiwg doctor', '--json', '--limit', '10']),
    JSON.stringify({ results: [{ name: 'aiwg-doctor' }] })],
  [JSON.stringify(['show', 'skill', 'aiwg-doctor', '--body']), '# Offline doctor skill'],
  [JSON.stringify(['index', 'stats', '--json']), JSON.stringify({ totalArtifacts: 0 })],
  [JSON.stringify(['runtime-info', '--check', 'aiwg']), 'aiwg: available (offline fixture)'],
]);
const args = JSON.stringify(process.argv.slice(2));
if (!replies.has(args)) {
  console.error(`Unexpected doctor discovery probe: ${args}`);
  process.exitCode = 2;
} else {
  appendFileSync('doctor-probe-calls.jsonl', `${args}\n`);
  console.log(replies.get(args));
}
