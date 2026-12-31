// Unshipped OS fixture. Use the production entry, router, signing checks and registry.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtime } from '../../../dist/src/effects/host-registry/runtime.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';

if (process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY) throw new Error('Expected detached CLI');
const [home, ...args] = process.argv.slice(2);
installHostRegistryUnitAccount(home, runtime, { allowTmpfs: true });
runtime.approvalAnchor = { path: join(home, 'approvers.json'), uid: process.getuid() };
const entry = new URL('../../../bin/aiwg.mjs', import.meta.url);
process.argv = [process.execPath, fileURLToPath(entry), 'effect', 'keys', 'adopt', ...args];
await import(entry.href);
