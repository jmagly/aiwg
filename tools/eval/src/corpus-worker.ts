// Isolated one-shot fixture worker; the parent supplies the watchdog and captures crash cost.
import { executeCorpusFixture } from './corpus-flow.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const { fixture, edges } = JSON.parse(input);
process.stdout.write(JSON.stringify(await executeCorpusFixture(fixture, edges)));
