/** Shared offline CLI fixtures; all persistent state lives in a temporary tree. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemorySecretStore, type SecretStore } from '../../../../src/auth/credential-store.js';
import { createEffectHandler, type EffectCliDeps } from '../../../../src/cli/handlers/effect.js';
import { memoryCheckpointSink, payloadDigest } from '../../../../src/effects/index.js';

export interface Env {
  root: string;
  project: string;
  artifacts: string;
  stores: Map<string, SecretStore>;
  deps: EffectCliDeps;
  clock: { now: number };
  outputs: string[];
  run(args: string[], extra?: Partial<EffectCliDeps>): Promise<{ exitCode: number; json: any; raw: string }>;
  ledgerDir(subsystem?: string): string;
}

export function makeEnv(options: { tenant?: string; project?: string; detached?: boolean } = {}): Env {
  const root = mkdtempSync(join(tmpdir(), 'aiwg-effect-cli-'));
  const project = join(root, 'project');
  const artifacts = join(root, 'artifact-root');
  mkdirSync(join(project, '.aiwg'), { recursive: true });
  if (!options.detached) mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(project, '.aiwg-location'), `${artifacts}\n`);
  writeFileSync(join(project, '.aiwg', 'aiwg.config'), JSON.stringify({
    version: '1', providers: ['claude'], installed: {}, scripts: {},
    effects: { tenant: options.tenant ?? 'local', project: options.project ?? 'example/repo' },
  }, null, 2));
  execFileSync('git', ['init', '-q', project], { timeout: 20_000, stdio: 'ignore' });
  const stores = new Map<string, SecretStore>();
  const clock = { now: Date.parse('2026-09-25T10:00:00.000Z') };
  const deps: EffectCliDeps = {
    keyStore: (role, account) => {
      const key = `${role}:${account}`;
      if (!stores.has(key)) stores.set(key, new MemorySecretStore());
      return stores.get(key)!;
    },
    sink: memoryCheckpointSink(),
    clock: () => { clock.now += 1000; return clock.now; },
    lockTimeoutMs: 20_000,
  };
  const outputs: string[] = [];
  return {
    root, project, artifacts, stores, deps, clock, outputs,
    async run(args, extra = {}) {
      const handler = createEffectHandler({ ...deps, ...extra });
      const result = await handler.execute({ args, rawArgs: ['effect', ...args], cwd: project, frameworkRoot: process.cwd() });
      const raw = result.message ?? '';
      outputs.push(raw);
      let json: any = null;
      try { json = JSON.parse(raw); } catch { /* text format */ }
      return { exitCode: result.exitCode, json, raw };
    },
    ledgerDir: (subsystem = 'delivery') => join(artifacts, 'effects', subsystem),
  };
}

export const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap(name => {
  const file = join(dir, name);
  return statSync(file).isDirectory() ? files(file) : [file];
}) : []);

export let env: Env;
export function resetEffectEnv(): void { env = makeEnv(); }
export async function setupEffectEnv(): Promise<void> {
  resetEffectEnv();
  if ((await env.run(['keys', 'init'])).exitCode !== 0) throw new Error('Effect CLI fixture key initialization failed');
}

export function fileTarget(relative: string, contents: string): { target: string; digest: string } {
  const path = join(env.project, relative);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, contents);
  const digest = payloadDigest(contents);
  return { target: `file:${relative}@${digest}`, digest };
}

export const fileIdentity = (target: string) => ['--kind', 'file.digest', '--target', target, '--ctx', 'purpose=release-notes'];

