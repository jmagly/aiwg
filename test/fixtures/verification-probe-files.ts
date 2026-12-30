// Keep fake probe sentinel names faithful to /tmp while storing their bytes in private TMPDIR.
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const cleanups: Array<() => void> = [];
type FileSystem = typeof import('node:fs');
export function verificationProbeFiles(fs: FileSystem): Partial<FileSystem> {
  const root = fs.mkdtempSync(join(tmpdir(), 'aiwg-probe-files-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const redirect = <T>(file: T): T => typeof file === 'string'
    && (/^\/(?:var\/)?tmp\/\.aiwg-bwrap-probe-[^/]+-(?:read|write)$/.test(file)
      || /^\/tmp\/aiwg-verify-fake-(?:tmpmark|notmark)-[^/]+\//.test(file))
    ? join(root, file.slice(1)) as T : file;
  const mapped = <T extends (...args: any[]) => any>(operation: T): T =>
    ((file: unknown, ...args: unknown[]) => operation(redirect(file), ...args)) as T;
  return {
    existsSync: mapped(fs.existsSync), readFileSync: mapped(fs.readFileSync), rmSync: mapped(fs.rmSync),
    writeFileSync: ((file, ...args) => {
      const target = redirect(file);
      if (target !== file) fs.mkdirSync(dirname(target as string), { recursive: true, mode: 0o700 });
      return fs.writeFileSync(target, ...args);
    }) as FileSystem['writeFileSync'],
  };
}
export function cleanupVerificationProbeFiles(): void { cleanups.splice(0).forEach(cleanup => cleanup()); }
