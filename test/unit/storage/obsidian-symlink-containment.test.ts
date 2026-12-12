import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ObsidianAdapter } from '../../../src/storage/backends/obsidian.js';

describe('Obsidian realpath containment (#4893)', () => {
  let temp: string, vault: string, outside: string, adapter: ObsidianAdapter;
  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'obsidian-containment-'));
    vault = join(temp, 'vault');
    outside = join(temp, 'vault-outside');
    await mkdir(join(vault, '.obsidian'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'existing.md'), 'outside');
    await writeFile(join(vault, '.obsidian', 'app.json'), 'config');
    await symlink(outside, join(vault, 'escape'), 'dir');
    await symlink(join(outside, 'existing.md'), join(vault, 'file.md'));
    await symlink(join(vault, '.obsidian'), join(vault, 'config-alias'), 'dir');
    adapter = new ObsidianAdapter({ type: 'obsidian', vault, useCli: false });
    await adapter.init();
  });
  afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

  it.each(['escape/existing.md', 'file.md', 'escape/missing/deep/note.md'])(
    'refuses read, write, delete and list through %s', async (path) => {
      await expect(adapter.read(path)).rejects.toThrow(/escapes.*root/);
      await expect(adapter.write(path, 'changed')).rejects.toThrow(/escapes.*root/);
      await expect(adapter.delete(path)).rejects.toThrow(/escapes.*root/);
      await expect(adapter.list(path)).rejects.toThrow(/escapes.*root/);
      expect(await readFile(join(outside, 'existing.md'), 'utf8')).toBe('outside');
      await expect(access(join(outside, 'missing'))).rejects.toThrow();
    },
  );

  it('protects vault config through aliases, including missing descendants', async () => {
    for (const path of ['config-alias/app.json', 'config-alias/new/deep/note.md']) {
      await expect(adapter.read(path)).rejects.toThrow(/refusing to operate on \.obsidian\//);
      await expect(adapter.write(path, 'changed')).rejects.toThrow(/refusing to operate on \.obsidian\//);
      await expect(adapter.delete(path)).rejects.toThrow(/refusing to operate on \.obsidian\//);
      await expect(adapter.list(path)).rejects.toThrow(/refusing to operate on \.obsidian\//);
    }
    expect(await readFile(join(vault, '.obsidian', 'app.json'), 'utf8')).toBe('config');
  });

  it.each(['escape', 'config-alias', '../vault-outside'])(
    'refuses an unsafe configured folder %s even for an empty list prefix', async (folder) => {
      const scoped = new ObsidianAdapter({ type: 'obsidian', vault, folder, useCli: false });
      await expect(scoped.init()).rejects.toThrow(/escapes.*root|refusing to operate/);
      await expect(scoped.list('')).rejects.toThrow(/escapes.*root|refusing to operate/);
      await expect(scoped.write('new/deep/note.md', 'changed')).rejects.toThrow(/escapes.*root|refusing to operate/);
      await expect(access(join(outside, 'new'))).rejects.toThrow();
    },
  );

  it('creates missing scoped content and permits aliases inside the folder', async () => {
    const scoped = new ObsidianAdapter({ type: 'obsidian', vault, folder: 'AIWG/memory', useCli: false });
    await scoped.init();
    await scoped.write('new/deep/note.md', 'safe');
    await symlink(join(vault, 'AIWG/memory/new'), join(vault, 'AIWG/memory/alias'), 'dir');
    expect(await scoped.read('alias/deep/note.md')).toBe('safe');
    expect((await scoped.list('')).map(entry => entry.path)).toEqual(['new/deep/note.md']);
    await scoped.delete('alias/deep/note.md');
    expect(await scoped.read('new/deep/note.md')).toBeNull();
  });

  it('refuses dangling links that would create content outside the vault', async () => {
    await symlink(join(outside, 'new.md'), join(vault, 'dangling.md'));
    await symlink(join(outside, 'new-dir'), join(vault, 'dangling-dir'), 'dir');
    for (const path of ['dangling.md', 'dangling-dir/note.md']) {
      await expect(adapter.write(path, 'escaped')).rejects.toThrow();
      await expect(adapter.read(path)).rejects.toThrow();
      await expect(adapter.delete(path)).rejects.toThrow();
    }
    await expect(access(join(outside, 'new.md'))).rejects.toThrow();
    await expect(access(join(outside, 'new-dir'))).rejects.toThrow();
    expect(await adapter.list('')).toEqual([]);
  });

  it('refuses to replace or delete a final link even when it stays inside', async () => {
    await adapter.write('real.md', 'safe');
    await symlink(join(vault, 'real.md'), join(vault, 'inside.md'));
    expect(await adapter.read('inside.md')).toBe('safe');
    await expect(adapter.write('inside.md', 'changed')).rejects.toThrow(/symlink/);
    await expect(adapter.delete('inside.md')).rejects.toThrow(/symlink/);
    expect(await adapter.read('real.md')).toBe('safe');
  });

  it('keeps names that only begin with two dots, and roots created after first use', async () => {
    await adapter.write('..note.md', 'safe');
    expect(await adapter.read('..note.md')).toBe('safe');
    const late = join(temp, 'late');
    const later = new ObsidianAdapter({ type: 'obsidian', vault: late, useCli: false });
    expect(await later.read('a.md')).toBeNull();
    expect(await later.list('')).toEqual([]);
    await mkdir(late);
    await writeFile(join(late, 'a.md'), 'late');
    expect(await later.read('a.md')).toBe('late');
  });
});
