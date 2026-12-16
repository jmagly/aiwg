// Explicit synthetic host stores for unsigned-projection tests; never derives coordinates from project data.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
export function workerFixtureKeyPath(home, workspace) {
  if (home === userInfo().homedir) throw new Error('Temporary fixture account required');
  return join(home, 'synthetic-worker-keys', createHash('sha256').update(workspace).digest('hex'), 'synthetic-ledger-key');
}
export async function provisionWorkerFixtureKey(home, workspace) {
  const file = workerFixtureKeyPath(home, workspace);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  try { await readFile(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const secret = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
    try { await writeFile(file, secret, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  return file;
}
