// Publish only exact receipt files written by this launch's host audit operation.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { withWrittenFileObserver } from '../storage/written-files.js';

export async function withRoleScopeRecords<T>(finalPath: string | undefined, work: () => Promise<T>): Promise<T> {
  if (!finalPath) return work();
  let handle;
  try { handle = await open(`${finalPath}.scope-records.jsonl`, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return work(); throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o077)) throw new Error('Unsafe role scope record file');
    const seen = new Set<string>();
    return await withWrittenFileObserver(async filename => {
      if (seen.has(filename)) return;
      if (seen.size >= 4096) throw new Error('Role scope record file count limit exceeded');
      seen.add(filename);
      const line = JSON.stringify(filename) + '\n';
      if ((await handle!.stat()).size + Buffer.byteLength(line) > 1048576) throw new Error('Role scope record bytes limit exceeded');
      await handle!.write(line); await handle!.sync();
    }, work);
  } finally { await handle.close(); }
}
