// Unsafe ancestor diagnostics use synthetic metadata, independent of host uid and mounts.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { checkedAncestors } from '../../../../src/effects/host-registry/files.mjs';
import { readRegistry, readJevRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { validateShape } from '../../../../src/effects/host-registry/schema.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';

// Use the real uid so genuine parent folders (lane temp roots) pass; only the patched folder fails.
const realUid = process.getuid?.() ?? 0;
const uid = realUid === 0 ? 1001 : realUid; // root-owned parents pass for any uid
const sentence = "This folder looks like it's owned by a sandbox or container mapping, not a real user. Run this command from your own terminal outside the sandbox.";
let home: string, restore: () => void;
let metadata: { uid: number; mode: number; isDirectory: () => boolean };
let overflow: string | Error;
let workerMarker: boolean;
const original = { ...runtime };
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'ancestor-refusal-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  runtime.accountContext = { ...runtime.accountContext, uid };
  runtime.uid = runtime.euid = () => uid;
  runtime.platform = () => 'linux';
  metadata = { uid, mode: 0o40700, isDirectory: () => true };
  overflow = '424242\n';
  workerMarker = false;
  const previous = runtime.fs;
  runtime.fs = { ...previous,
    lstatSync(path: string, ...args: any[]) {
      if (path === '/run/aiwg-role/boundary') {
        if (workerMarker) return {};
        throw Object.assign(new Error('absent boundary fixture'), { code: 'ENOENT' });
      }
      const st = previous.lstatSync(path, ...args);
      return path === home ? new Proxy(st, { get(value, key) {
        if (Object.hasOwn(metadata, key)) return metadata[key as keyof typeof metadata];
        const field = Reflect.get(value, key); return typeof field === 'function' ? field.bind(value) : field;
      } }) : st;
    },
    readFileSync(path: string, ...args: any[]) {
      if (path === '/proc/sys/kernel/overflowuid') {
        if (overflow instanceof Error) throw overflow;
        return overflow;
      }
      return previous.readFileSync(path, ...args);
    },
  };
});
afterEach(() => { vi.unstubAllEnvs(); restore(); Object.assign(runtime, original); fs.rmSync(home, { recursive: true, force: true }); });

describe.each([['signing', readRegistry], ['Jev absence diagnosis', readJevRegistry]] as const)('%s ancestor refusal', (_name, read) => {
  it.each([
    ['owner', { uid: 2345 }, `owned by uid 2345; expected you (uid ${uid}) or root`],
    ['group mode', { mode: 0o40720 }, 'group- or other-writable without the sticky bit'],
    ['other mode', { mode: 0o40702 }, 'group- or other-writable without the sticky bit'],
    ['file', { isDirectory: () => false }, 'not a directory'],
  ])('names the folder and rule for %s', async (_rule, patch, detail) => {
    Object.assign(metadata, patch);
    await expect(read()).rejects.toMatchObject({ code: 'REGISTRY_ANCESTOR_UNSAFE', exitCode: 6 });
    await expect(read()).rejects.toThrow(`Folder ${JSON.stringify(home)}: ${detail}`);
    await expect(read()).rejects.not.toThrow(sentence);
  });

  it.each([65534, 424242])('explains sandbox ownership for uid %s through the runtime seam', async owner => {
    metadata.uid = owner;
    await expect(read()).rejects.toThrow(`owned by uid ${owner}; expected you (uid ${uid}) or root`);
    await expect(read()).rejects.toThrow(sentence);
  });

  it.each(['environment', 'marker'])('omits the folder locator on a worker channel (%s)', async channel => {
    metadata.uid = 65534;
    if (channel === 'environment') vi.stubEnv('AIWG_ROLE_BOUNDARY', 'worker');
    else workerMarker = true;
    const error = await read().catch((e: Error) => e);
    expect(error.message).toContain(`Folder: owned by uid 65534; expected you (uid ${uid}) or root`);
    expect(error.message).toContain(sentence);
    expect(error.message).not.toContain(home);
  });
});

it.each([new Error('unavailable'), 'invalid', '-1', ''])('keeps ownership diagnostics when overflowuid is %s', async value => {
  metadata.uid = 2345; overflow = value;
  await expect(readRegistry()).rejects.toThrow(`Folder ${JSON.stringify(home)}: owned by uid 2345`);
  await expect(readRegistry()).rejects.not.toThrow(sentence);
});

it('still explains uid 65534 when overflowuid cannot be read', async () => {
  metadata.uid = 65534; overflow = new Error('unavailable');
  await expect(readRegistry()).rejects.toThrow(sentence);
});

it('preserves the stricter source owner rule after reaching the user directory', () => {
  const child = join(home, 'source'); fs.mkdirSync(child);
  const previous = runtime.fs;
  runtime.fs = { ...previous, lstatSync(path: string, ...args: any[]) {
    const st = previous.lstatSync(path, ...args);
    return path === child ? { ...st, uid: 0, mode: 0o40755, isDirectory: () => true, isSymbolicLink: () => false } : st;
  } };
  expect(() => checkedAncestors(child, uid, undefined, true)).toThrow(`Folder ${JSON.stringify(child)}: owned by uid 0; expected you (uid ${uid}) here`);
});

describe.each([65534, 424242])('sandbox uid %s public diagnostics', owner => {
  it.each([['status', '--json'], ['inspect', '--format', 'json']])('keeps %s detail and the existing schema state', async (...args) => {
    metadata.uid = owner;
    const result = await registryStatus(home);
    // The schema has no unknown/unavailable registryState; retain it with the sandbox sentence first.
    expect(result).toMatchObject({ reason: 'REGISTRY_ANCESTOR_UNSAFE', status: 'refused', registryState: 'repair-needed', exitCode: 6 });
    expect(result.reasonDetail!.startsWith(`${sentence}\n`)).toBe(true);
    expect(result.reasonDetail).toContain(`Folder ${JSON.stringify(home)}: owned by uid ${owner}`);
    validateShape('output', result);
    const command = await registryKeysCommand({ cwd: home, args: ['keys', ...args] } as any);
    expect(command!.exitCode).toBe(6);
    const output = JSON.parse(command!.message!);
    expect(output.reasonDetail).toBe(result.reasonDetail);
    expect(output.registryState).toBe('repair-needed');
  });
});

describe.each(['environment', 'marker'])('public worker channel (%s)', channel => {
  it.each([['status', '--json'], ['inspect', '--format', 'json']])('redacts public %s output', async (...args) => {
    metadata.uid = 65534;
    if (channel === 'environment') vi.stubEnv('AIWG_ROLE_BOUNDARY', 'worker');
    else workerMarker = true;
    const result = await registryKeysCommand({ cwd: home, args: ['keys', ...args] } as any);
    const output = JSON.parse(result!.message!);
    expect(output).toMatchObject({ redacted: true, reason: 'OPERATOR_ACTION_REQUIRED', remediationArgv: [], adoptArgv: [] });
    expect(output).not.toHaveProperty('reasonDetail');
    expect(result!.message).not.toContain(home);
  });
});
