// Fake op/bw CLI: deterministic disposable key and synthetic refusal/output modes only.
import { createPrivateKey } from 'node:crypto';
const args = process.argv.slice(2), mode = process.env.SOURCE_FIXTURE_MODE;
if (mode === 'silent-exit1') process.exit(1);
if (mode === 'stderr-exit1') { process.stderr.write('synthetic-private-stderr'); process.exit(1); }
if (mode === 'hang') { setInterval(() => {}, 1000); }
else if (mode === 'oversized') process.stdout.write('x'.repeat(20000));
else if (mode === 'malformed') process.stdout.write('not-a-key');
else if (args[0] === 'status' && mode === 'null-status') process.stdout.write('null');
else if (args[0] === 'status') process.stdout.write(JSON.stringify({ status: mode === 'locked' ? 'locked' : 'unlocked',
  serverUrl: mode === 'wrong-server' ? 'https://other.example' : 'https://bw.example', userId: mode === 'wrong-user' ? 'other' : '11111111-1111-4111-8111-111111111111' }));
else if (args[0] === 'sync') { if (mode === 'sync-failed') process.exit(1); process.stdout.write('{}'); }
else {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 42)]), type: 'pkcs8', format: 'der' });
  process.stdout.write(key.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
}
