// Test-only signer; the throwaway private key is created and read only by child processes.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
const [mode, directory] = process.argv.slice(2);
const path = join(directory, 'child-private.pem');
if (mode === 'init') {
  const pair = generateKeyPairSync('ed25519');
  writeFileSync(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  process.exit(0);
}
const key = createPrivateKey(readFileSync(path));
const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
const keyid = `sha256:${createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex')}`;
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
let timer, request, grandchild;
writeFileSync(join(directory, 'leader.pid'), String(process.pid));
const reader = createInterface({ input: process.stdin });
reader.on('line', line => {
  const message = JSON.parse(line);
  if (message.op === 'describe') {
    if (mode === 'slow-describe') { timer = setTimeout(() => {}, 60000); return; }
    if (mode === 'stderr-canary') process.stderr.write('PIN=synthetic-pin TOKEN=synthetic-token SECRET=synthetic-secret');
    if (mode === 'bad-json') return process.stdout.write('{\n');
    if (mode === 'duplicate') return process.stdout.write(`{"v":1,"v":1,"id":"${message.id}","ok":true,"result":{}}\n`);
    if (mode === 'escaped-duplicate') return process.stdout.write(`{"v":1,"\\u0076":1,"id":"${message.id}","ok":true,"result":{}}\n`);
    if (mode === 'bad-utf8') return process.stdout.write(Buffer.from([0xff, 10]));
    if (mode === 'oversize') return process.stdout.write('x'.repeat(4097));
    if (mode === 'stderr-overflow') return process.stderr.write('x'.repeat(16385));
    if (mode === 'eof') return process.exit(0);
    if (mode === 'unsolicited') return emit({ v: 1, id: message.id, ok: true, result: { keyid, signature: Buffer.alloc(64).toString('base64') } });
    if (mode === 'unknown-error') return emit({ v: 1, id: message.id, ok: false, error: { code: 'SECRET_CANARY_UNKNOWN' } });
    if (mode.startsWith('error-')) return emit({ v: 1, id: message.id, ok: false, error: { code: mode.slice(6) } });
    const result = { algorithm: 'ed25519', keyid, publicKey, interaction: Object.keys(message.config).length ? 'required' : 'none', maxMessageBytes: mode === 'lower-cap' ? 32 : mode === 'raise-cap' ? 1025 : 1024 };
    if (mode === 'wrong-key') result.publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    if (mode === 'unknown-field') result.extra = 'secret-canary';
    if (mode === 'spki-only') result.publicKey = createPublicKey(generateKeyPairSync('ed25519').privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
    const response = { v: 1, id: mode === 'wrong-id' ? '00000000-0000-4000-8000-000000000000' : message.id, ok: true, result };
    emit(response);
    if (mode === 'duplicate-response') emit(response);
    if (mode === 'out-of-order') emit({ v: 1, id: message.id, ok: true, result: { keyid, signature: Buffer.alloc(64).toString('base64') } });
  } else if (message.op === 'cancel') {
    writeFileSync(join(directory, 'cancelled'), 'true');
    emit({ v: 1, id: message.id, ok: true, result: { cancelled: true } });
    if (mode === 'late' && request) emit({ v: 1, id: request.id, ok: true, result: { keyid, signature: sign(null, Buffer.from(request.bytes, 'base64'), key).toString('base64') } });
  } else if (message.op === 'sign') {
    request = message;
    if (mode.startsWith('sign-error-')) return emit({ v: 1, id: message.id, ok: false, error: { code: mode.slice(11) } });
    if (mode === 'stdout-overflow') return process.stdout.write('x'.repeat(65537));
    writeFileSync(join(directory, 'dispatched'), 'true');
    if (mode === 'canary') writeFileSync(join(directory, 'observation.json'), JSON.stringify({ env: process.env, argv: process.argv, message }));
    if (['fork', 'holder', 'leader-exits', 'success-descendant'].includes(mode)) {
      const childCode = `const fs = require('node:fs');
        process.on('SIGTERM', () => fs.writeFileSync(process.argv[2], 'term'));
        fs.writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);`;
      grandchild = spawn(process.execPath, ['-e', childCode, join(directory, 'grandchild.pid'), join(directory, 'term-seen')],
        { env: childTempEnv(), timeout: mode === 'success-descendant' ? 0 : 30000, killSignal: 'SIGKILL', stdio: ['ignore', mode === 'success-descendant' ? 'ignore' : 'inherit', 'ignore'] });
      if (mode === 'success-descendant') grandchild.unref();
      // The pid file is published by the child after installing its TERM handler.

      if (mode === 'leader-exits') return process.exit(0);
    }
    if (['slow', 'late', 'fork', 'holder'].includes(mode)) { timer = setTimeout(() => {}, 60000); return; }
    const bytes = mode === 'wrong-signature' ? Buffer.from('other bytes') : Buffer.from(message.bytes, 'base64');
    const signature = mode === 'bad-base64' ? 'AAAA=' : sign(null, bytes, key).toString('base64');
    const reply = { v: 1, id: message.id, ok: true, result: { keyid: mode === 'sign-keyid' ? 'sha256:' + '0'.repeat(64) : keyid, signature } };
    if (mode === 'success-descendant') {
      timer = setInterval(() => {
        try { readFileSync(join(directory, 'grandchild.pid')); } catch { return; }
        clearInterval(timer); emit(reply);
      }, 10); return;
    }
    if (mode === 'delayed-sign') { timer = setTimeout(() => emit(reply), 200); return; }
    emit(reply);
    if (mode === 'second-sign-response') emit(reply);
    if (mode === 'partial-after-success') process.stdout.write('{');
    if (mode === 'extra-output') process.stdout.write('extra\n');
    if (mode === 'nonzero') process.exitCode = 9;
  }
});
reader.on('close', () => { if (mode !== 'holder') clearTimeout(timer); });
// Cooperative termination reaps the child; the host must also kill uncooperative groups.
process.on('SIGTERM', () => {
  if (mode === 'holder') return;
  clearTimeout(timer);
  if (grandchild) { grandchild.once('close', () => process.exit(0)); grandchild.kill('SIGTERM'); }
  else process.exit(0);
});
