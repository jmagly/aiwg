// Disposable pinned fixture installation; key initialization runs in a separate child.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { processSignerProvider, type PluginProvider, type ProcessSignerOptions } from '../../../src/effects/process-signer.js';
import type { HostTool } from '../../../src/effects/host-registry/schema-types.js';
export const fileDigest = (path: string) => `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
export function processFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'process-signer-'));
  const fixture = join(directory, 'test/fixtures/effects/signer-plugin.mjs');
  const helper = join(directory, 'test/helpers/child-temp-env.mjs');
  for (const [source, target] of [['test/fixtures/effects/signer-plugin.mjs', fixture], ['test/helpers/child-temp-env.mjs', helper]]) {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(resolve(source), target); chmodSync(target, 0o600);
  }
  const executable = realpathSync(process.execPath), stat = statSync(executable);
  const publicSpkiDer = execFileSync(executable, [fixture, 'init', directory], { env: childTempEnv(), timeout: 5000, encoding: 'utf8' }).trim();
  const tool: HostTool = { id: 'fixture-node', path: executable, ownerUid: stat.uid, mode: stat.mode & 0o7777,
    digest: fileDigest(executable), version: process.version, dependencies: [fixture, helper].map(path => ({ path, digest: fileDigest(path) })) };
  const record = (mode = 'good'): PluginProvider => ({ id: 'fixture', kind: 'plugin', toolRef: tool.id, publicSpkiDer,
    interaction: 'none', qualification: null, escrowLocations: [], args: [fixture, mode, directory], protocol: 'aiwg-signer.v1', maxMessageBytes: 1024 });
  return { directory, fixture, tool, record, provider: (mode = 'good', options: Partial<ProcessSignerOptions> = {}) => processSignerProvider(record(mode), { tool, ...options }),
    cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
