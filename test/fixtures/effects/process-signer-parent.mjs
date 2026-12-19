// Disposable parent for proving group cleanup when the embedding host terminates.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';
const [modulePath, configuration, hostHandlerLog] = process.argv.slice(2);
// Optional: an embedding host that handles SIGHUP itself and must see it exactly once.
if (hostHandlerLog) process.on('SIGHUP', () => { appendFileSync(hostHandlerLog, 'h'); setTimeout(() => process.exit(0), 1500); });
const { processSignerProvider } = await import(pathToFileURL(modulePath).href);
const { provider, tool } = JSON.parse(readFileSync(configuration, 'utf8'));
process.on('SIGUSR2', () => process.exit(0));
const signer = await processSignerProvider(provider, { tool }).load();
try { await signer.sign(Buffer.from('shutdown probe')); }
finally { await signer.dispose(); }
