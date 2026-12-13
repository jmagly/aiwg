// Model-free fake Codex sandbox failures, with an attempt counter for retry checks.
import { appendFileSync, readFileSync } from 'node:fs';
const counter = process.env.PROBE_COUNTER;
appendFileSync(counter, 'attempt\n');
const attempt = readFileSync(counter, 'utf8').trim().split('\n').length;
switch (process.env.PROBE_SCENARIO) {
  case 'refusal':
    console.error('bwrap: loopback: Operation not permitted; token=synthetic-token; Bearer synthetic-bearer');
    console.error(process.env.API_KEY);
    console.error('x'.repeat(8000));
    process.exit(23);
    break;
  case 'signal': process.kill(process.pid, 'SIGTERM'); break;
  case 'timeout': console.error('waiting for sandbox'); setTimeout(() => {}, 60_000); break;
  case 'retry': if (attempt === 1) setTimeout(() => {}, 60_000); break;
  case 'overflow': process.stderr.write('x'.repeat(128 * 1024)); break;
  default: process.exit(90);
}
