// Published packages carry dist, while source checkouts also carry src.
import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

it('retains the role implementation digest when only the packaged vendor module is available', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  const root = new URL('../../../', import.meta.url);
  const source = new URL('src/models/worker-role-vendors.mjs', root);
  const packaged = new URL('dist/src/models/worker-role-vendors.mjs', root);
  expect(actual.existsSync(source)).toBe(true);
  expect(actual.existsSync(packaged)).toBe(true);
  const checkout = workerRoleRuntimeBinding();
  try {
    // Keep real file reads and bytes; simulate the published layout's absent src.
    vi.mocked(existsSync).mockImplementation(path => String(path) === source.href ? false : actual.existsSync(path));
    expect(workerRoleRuntimeBinding()).toEqual(checkout);
    expect(existsSync).toHaveBeenCalledWith(source);
  } finally { vi.mocked(existsSync).mockImplementation(actual.existsSync); }
});
