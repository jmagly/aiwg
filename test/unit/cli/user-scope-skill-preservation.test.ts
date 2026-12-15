// User mirroring must not overwrite preserved legacy Claude skill edits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mirrorSkillDirsToUserScope } from '../../../src/cli/scope-resolver.js';
import { recordManagedCopy } from '../../helpers/managed-copy-fixture.js';

let root: string;
const write = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body);
};
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-5011-mirror-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

it.each(['unchanged', 'edited-skill', 'edited-resource', 'marker-only'])
('mirrors only a verifiable unchanged target (%s)', async state => {
  const source = path.join(root, 'project'), target = path.join(root, 'home');
  const old = path.join(target, 'config/SKILL.md');
  write(path.join(source, 'config/SKILL.md'), 'Incoming project skill\n');
  write(old, 'Old user skill\n');
  write(path.join(target, 'config/.aiwg-managed'), 'aiwg\n');
  if (state !== 'marker-only') recordManagedCopy(old);
  if (state === 'edited-skill') fs.appendFileSync(old, 'User edit\n');
  if (state === 'edited-resource') {
    const resource = path.join(target, 'config/resource.txt');
    write(resource, 'Original resource\n'); recordManagedCopy(resource);
    fs.appendFileSync(resource, 'User edit\n');
    write(path.join(source, 'config/resource.txt'), 'Incoming resource\n');
  }
  const original = fs.readFileSync(old);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await mirrorSkillDirsToUserScope([source], target);
  expect(result.count).toBe(state === 'unchanged' ? 1 : 0);
  if (state === 'unchanged') expect(fs.readFileSync(old, 'utf8')).toBe('Incoming project skill\n');
  else { expect(fs.readFileSync(old)).toEqual(original); expect(warn).toHaveBeenCalled(); }
  if (state === 'edited-resource') expect(fs.readFileSync(path.join(target, 'config/resource.txt'), 'utf8')).toContain('User edit');
});
