// Captures bounded input bytes and detects replacement, mutation, disappearance and late creation.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { payloadDigest } from '../effects/identity.js';
import type { AuthorizationAdoptionPlan } from './hitl-schema-types.js';
type Input = AuthorizationAdoptionPlan['inputs'][number];
const signature = (s: Awaited<ReturnType<typeof lstat>>) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
export class AdoptionInputs {
  readonly inputs: Input[] = [];
  private captured = new Map<string, { input: Input; text: string | null; stamp: string; canonical: string }>();
  async read(file: string, kind: Input['kind'], required = false): Promise<string | null> {
    file = resolve(file);
    const previous = this.captured.get(file);
    if (previous) return previous.text;
    let stamp = '', canonical = '', text: string | null = null;
    const input: Input = { path: file, kind, status: 'absent' };
    try {
      const before = await lstat(file);
      if (!before.isFile() || before.isSymbolicLink()) throw new Error('regular-file-required');
      canonical = await realpath(file);
      if (kind === 'evidence') {
        for (let parent = dirname(file); ; parent = dirname(parent)) {
          if ((await lstat(parent)).isSymbolicLink()) throw new Error('evidence-symlink');
          if (parent === dirname(parent)) break;
        }
      }
      if (before.size > 1024 * 1024) throw new Error('input-too-large');
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = await handle.stat();
        if (signature(before) !== signature(opened)) throw new Error('stale-input');
        // A bounded read also limits concurrent growth after the first stat.
        const buffer = Buffer.alloc(1024 * 1024 + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > 1024 * 1024) throw new Error('input-too-large');
        text = buffer.subarray(0, bytesRead).toString('utf8');
        input.sha256 = payloadDigest(buffer.subarray(0, bytesRead));
        const after = await handle.stat();
        if (signature(before) !== signature(after) || bytesRead !== after.size) throw new Error('stale-input');
        stamp = signature(after);
      } finally { await handle.close(); }
      input.status = 'read';
    } catch (error) {
      if (!absent(error) || required) throw new Error(`Authorization adoption input error (${kind}): ${
        error instanceof Error && ['regular-file-required', 'input-too-large', 'evidence-symlink', 'stale-input'].includes(error.message)
          ? error.message : 'unreadable-input'} (${file})`);
    }
    this.inputs.push(input); this.captured.set(file, { input, text, stamp, canonical });
    return text;
  }
  identity(file: string): string { return this.captured.get(resolve(file))!.stamp.split(':').slice(0, 2).join(':'); }
  unsupported(file: string) { this.captured.get(resolve(file))!.input.status = 'unsupported'; }
  async recheck(): Promise<void> {
    for (const [file, saved] of this.captured) {
      try {
        const current = await lstat(file);
        if (saved.text === null || !current.isFile() || signature(current) !== saved.stamp
          || await realpath(file) !== saved.canonical) throw new Error('stale-input');
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const buffer = Buffer.alloc(1024 * 1024 + 1);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          if (bytesRead > 1024 * 1024 || payloadDigest(buffer.subarray(0, bytesRead)) !== saved.input.sha256
            || signature(await handle.stat()) !== saved.stamp) throw new Error('stale-input');
        } finally { await handle.close(); }
      } catch (error) {
        if (absent(error) && saved.text === null) continue;
        throw new Error('Authorization adoption stale-input: an inspected input changed');
      }
    }
  }
}
