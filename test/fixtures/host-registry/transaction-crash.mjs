// Synthetic isolated-account SIGKILL fixture; this launcher is never packaged.
import * as fs from 'node:fs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { writeRegistryTransaction } from '../../../src/effects/host-registry/transaction.mjs';
const [home, inputFile, point] = process.argv.slice(2);
installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
const input = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
const previous = runtime.fs;
const die = () => process.kill(process.pid, 'SIGKILL');
runtime.fs = { ...previous,
  renameSync(from, to) {
    previous.renameSync(from, to);
    if (point.startsWith('publication-') && to === input.journal.files[Number(point.slice(12))]?.path) die();
    if ((point === 'archive' && to === input.archivePath) || (point === 'root' && to === input.journal.files[0].path) || (point === 'state' && to === input.journal.files[1].path)
      || (point === 'registry' && to === `${home}/.config/aiwg/security/key-registry.json`)) die();
    if (to === `${home}/.config/aiwg/security/transaction.json`) {
      const phase = JSON.parse(previous.readFileSync(to, 'utf8')).phase;
      if ((point === 'prepared' && phase === 'prepared') || (point === 'committed' && phase === 'committed')) die();
    }
  },
  unlinkSync(path) { previous.unlinkSync(path); if (point === 'deleted' && path === input.originalPath) die(); if (point === 'cleared' && path === `${home}/.config/aiwg/security/transaction.json`) die(); },
};
await writeRegistryTransaction({ ...input, env: {}, withProjectLocks: callback => callback(), recheck: async () => {}, snapshotFiles: async () => {
  if (input.snapshotContents) { for (const [path, text] of Object.entries(input.snapshotContents)) { fs.writeFileSync(path, text, { mode: 0o600 }); const fd = fs.openSync(path, 'r'); fs.fsyncSync(fd); fs.closeSync(fd); } return; }
  for (const file of input.journal.files) {
    fs.writeFileSync(file.beforeCopy, file.path === input.journal.files[0].path ? 'old-root' : 'old-state', { mode: 0o600 });
    fs.writeFileSync(file.afterCopy, file.path === input.journal.files[0].path ? 'new-root' : 'new-state', { mode: 0o600 });
    for (const path of [file.beforeCopy, file.afterCopy]) { const fd = fs.openSync(path, 'r'); fs.fsyncSync(fd); fs.closeSync(fd); }
  }
} });
