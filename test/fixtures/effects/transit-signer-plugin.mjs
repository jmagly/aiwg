// Test-only protocol wrapper: all authentication and HTTPS remain in the built-in adapter.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
const [modulePath, configPath] = process.argv.slice(2);
const { transitSignerProvider } = await import(pathToFileURL(modulePath).href);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const abort = new AbortController();
let signer;
const reader = createInterface({ input: process.stdin });
reader.on('line', async line => {
  const message = JSON.parse(line);
  try {
    if (message.op === 'cancel') { abort.abort(); await signer?.dispose(); signer = undefined; emit({ v: 1, id: message.id, ok: true, result: { cancelled: true } }); return; }
    if (message.op === 'describe') {
      // Only a disposable fake session can be supplied to this fixture, never production inputs.
      signer = await transitSignerProvider(config.provider, { env: {}, readCa: async () => Buffer.from(config.ca),
        readInput: async ref => config.syntheticInputs[ref], operationTimeoutMs: 8000 }).load({ signal: abort.signal });
      emit({ v: 1, id: message.id, ok: true, result: { algorithm: 'ed25519', keyid: signer.keyid,
        publicKey: signer.publicKey, interaction: 'none', maxMessageBytes: 1024 } });
    } else if (message.op === 'sign') {
      const signature = Buffer.from(await signer.sign(Buffer.from(message.bytes, 'base64'), { signal: abort.signal })).toString('base64');
      await signer.dispose(); signer = undefined;
      emit({ v: 1, id: message.id, ok: true, result: { keyid: `sha256:${createHash('sha256').update(Buffer.from(config.provider.publicSpkiDer, 'base64')).digest('hex')}`, signature } });
    }
  } catch { await signer?.dispose(); emit({ v: 1, id: message.id, ok: false, error: { code: 'UNAVAILABLE' } }); }
});
reader.on('close', async () => { await signer?.dispose(); });
