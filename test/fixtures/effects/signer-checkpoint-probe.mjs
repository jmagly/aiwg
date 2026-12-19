// Unrelated checkpoint child: observe public snapshots and its isolated environment.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [modulePath, directory] = process.argv.slice(2);
const { CheckpointManager } = await import(pathToFileURL(modulePath).href);
const manager = new CheckpointManager({ projectRoot: directory, stateDir: directory, sessionId: 'synthetic-checkpoint' });
mkdirSync(join(directory, 'checkpoints'), { recursive: true, mode: 0o700 });
console.log(JSON.stringify({ checkpoint: manager.captureCheckpoint(1), env: process.env, argv: process.argv }));
