// Real signer/lease/terminal owners with a synthetic vendor module in a disposable account.
import { mkdirSync, readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { processSignerProvider } from '../../../src/effects/process-signer.js';
import { acquireHardwareLock } from '../../../src/effects/hardware-lock.js';
const directory = process.argv[2];
installHostRegistryUnitAccount(directory, undefined, { allowTmpfs: true });
mkdirSync(join(directory, '.config/aiwg/security'), { mode: 0o700, recursive: true });
if (process.argv[3] === 'acquire') { acquireHardwareLock('12345678')(); process.exit(0); }
writeFileSync(join(directory, 'parent.pid'), String(process.pid));
const hash = (path: string) => `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
const tool = (id: string, path: string, dependencies: string[] = []) => {
  const st = statSync(path);
  return { id, path, digest: hash(path), ownerUid: st.uid, mode: st.mode & 0o7777, version: 'fixture',
    dependencies: dependencies.map(path => ({ path, digest: hash(path) })) };
};
const python = tool('python', realpathSync('/usr/bin/python3'), ['piv-signer.py', 'piv-terminal.py', 'piv-pkcs11.py', 'ykman'].map(name => join(directory, name)));
const module = tool('module', join(directory, 'libykcs11.so'));
const provider = { id: 'piv', kind: 'hardware' as const, toolRef: python.id, moduleRef: module.id, serial: '12345678', slot: '9c',
  protocol: 'aiwg-signer.v1' as const, maxMessageBytes: 1024, pinPolicy: 'always' as const, touchPolicy: 'always' as const,
  interaction: 'required' as const, qualification: null, escrowLocations: [],
  publicSpkiDer: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.alloc(32, 1)]).toString('base64') };
let signer;
try {
  signer = await processSignerProvider(provider, { tool: python, hardware: { module, lane: 'approval' },
    ...(process.argv[3] === 'operation-deadline' ? { operationTimeoutMs: 3000 } : {}) }).load();
  await signer.sign(Buffer.from('public fixture'));
  writeFileSync(join(directory, 'result'), 'success');
} catch (error) { writeFileSync(join(directory, 'result'), (error as Error).message); }
finally { await signer?.dispose(); }
