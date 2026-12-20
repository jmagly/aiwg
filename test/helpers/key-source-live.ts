// Disposable-account product IO for opt-in source tests; never accepts production qualification.
import { userInfo, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir, rmdir, readdir, readFile, lstat, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { checkedAncestors, checkedFile } from '../../src/effects/host-registry/files.mjs';
import { parseProtectedJson } from '../../src/effects/host-registry/json.mjs';
import { validateRegistry } from '../../src/effects/host-registry/schema.mjs';
import { linuxNativeEnvironment } from '../../src/effects/host-registry/environment.mjs';
import { assertNativeTool } from '../../src/effects/host-registry/native-tool.js';
import { keySourceProvider, isExportedSource } from '../../src/effects/key-sources.js';
import { assertSourceTool } from '../../src/effects/registered-key-sources.js';
import { assertNativeSourceUniqueness } from '../../src/effects/native-source-uniqueness.js';
import { runSourceCommand } from '../../src/effects/key-source-process.js';
import type { HostRegistry } from '../../src/effects/host-registry/schema-types.js';
import type { LedgerSignerProvider } from '../../src/effects/keys.js';
import { linkSourcePersistence } from '../../src/effects/key-source-cleanup.js';
import { sourceResultReason } from '../../src/effects/key-source-errors.js';
export async function liveFixture(variable = 'AIWG_TEST_KEY_SOURCE_REGISTRY') {
  const account = userInfo(), lane = process.env.AIWG_TEST_KEY_SOURCE;
  if (!account.username.startsWith('aiwg-source-') || process.platform !== 'linux') throw new Error('Use a disposable Linux aiwg-source-* account');
  const spec = process.env[variable];
  if (!spec || !spec.startsWith(account.homedir + '/')) throw new Error(`Supply ${variable} in the disposable account`);
  const safeRead = (path: string, limit: number) => { const recheck = checkedAncestors(dirname(path), account.uid); const bytes = checkedFile(path, account.uid, limit); recheck(); return bytes; };
  const registry = validateRegistry(parseProtectedJson(safeRead(spec, 1024 * 1024))) as HostRegistry;
  const provider = registry.providers[0];
  if (registry.providers.length !== 1 || !provider || !isExportedSource(provider)) throw new Error('One exported source fixture is required');
  const kind = lane === 'openbao' || lane === 'vault' ? 'vault-kv-v2' : lane === 'tpm' ? 'tpm-credential' : lane?.startsWith('op-') ? 'onepassword' : 'bitwarden';
  if (provider.kind !== kind) throw new Error('Live lane and fixture kind differ');
  const canaries = new Set<string>(), argv: string[][] = [], notices: string[] = [];
  const timings = { loads: [] as number[], cleanup: [] as number[], lockWait: [] as number[] };
  let reads = 0;
  const rawFactory = (record = provider) => keySourceProvider(record, {
    totalMs: 8000, readMs: 2000,
    env: process.env, environment: { HOME: account.homedir, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    // Adapter interoperability only. Production release switches remain false.
    qualify: async () => {}, preflight: async () => {}, accountUid: () => account.uid,
    notice: code => { notices.push(code); },
    readBlob: async () => { reads++; return provider.kind === 'tpm-credential' ? safeRead(provider.blobPath, 1024 * 1024) : Buffer.alloc(0); },
    readCa: async () => { reads++; return provider.kind === 'vault-kv-v2' ? safeRead(provider.caFile, 64 * 1024) : Buffer.alloc(0); },
    toolPath(ref) { const tool = registry.tools.find(t => t.id === ref); if (!tool) throw new Error('Pinned fixture tool missing'); assertSourceTool(tool); return tool.path; },
    async run(command) {
      reads++; argv.push([...command.args]);
      const bytes = await runSourceCommand(command);
      const text = bytes.toString('utf8').replace(/\r?\n$/, '');
      if (/^[A-Za-z0-9+/]{64}$/.test(text)) canaries.add(text);
      return bytes;
    },
    async readInput(ref) {
      const input = registry.credentialInputs.find(i => i.id === ref); if (!input) throw new Error('Fixture input missing');
      let bytes: Buffer;
      if (input.kind === 'private-file') bytes = safeRead(input.path, 4096);
      else {
        // This helper shares production's uniqueness refusal; no test-only arbitrary native lookup.
        assertNativeSourceUniqueness(process.platform);
        const tool = registry.tools.find(t => t.id === input.toolRef); if (!tool) throw new Error('Native fixture tool missing');
        assertNativeTool(tool);
        bytes = await runSourceCommand({ executable: tool.path, args: ['lookup', 'service', input.service, 'account', input.account],
          env: linuxNativeEnvironment(process.env), signal: AbortSignal.timeout(2000), timeoutMs: 2000, maxBytes: 4096 });
      }
      try { const value = bytes.toString('utf8').replace(/\r?\n$/, ''); canaries.add(value); return value; } finally { bytes.fill(0); }
    },
    async withStateLock(path, signal, work) {
      const started = performance.now();
      const recheck = checkedAncestors(path, account.uid, path), lock = join(path, '.aiwg-signing-read.lock');
      for (;;) {
        if (signal.aborted) throw new Error('Fixture lock cancelled');
        try { await mkdir(lock, { mode: 0o700 }); break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; await new Promise(resolve => setTimeout(resolve, 10)); }
      }
      timings.lockWait.push(Math.ceil(performance.now() - started));
      try { recheck(); return await work(); } finally { await rmdir(lock); }
    },
  });
  const factory = (record = provider): LedgerSignerProvider => {
    const raw = rawFactory(record);
    return { ...raw, async load(options) {
      const started = performance.now();
      try {
        const handle = await raw.load(options); let disposed = false;
        const wrapper = { ...handle, async dispose() {
          if (disposed) return handle.dispose(); disposed = true;
          const cleanup = performance.now(); try { await handle.dispose(); } finally { timings.cleanup.push(Math.ceil(performance.now() - cleanup)); }
        } };
        linkSourcePersistence(wrapper, handle); return wrapper;
      } finally { timings.loads.push(Math.ceil(performance.now() - started)); }
    } };
  };
  return { provider, registry, factory, account, canaries, argv, notices, timings, readCount: () => reads };
}
export async function measuredRefusal(provider: LedgerSignerProvider, cancelAfterMs?: number) {
  const started = performance.now(), controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  if (cancelAfterMs !== undefined) timer = setTimeout(() => controller.abort(), cancelAfterMs);
  try {
    const handle = await provider.load({ signal: controller.signal }); await handle.dispose();
    return { outcome: 'completed-before-refusal', reason: null, durationMs: Math.ceil(performance.now() - started) };
  } catch (error) {
    return { outcome: 'refused', reason: sourceResultReason(error) ?? 'LIVE_PHASE_REFUSED', durationMs: Math.ceil(performance.now() - started) };
  } finally { clearTimeout(timer); }
}
export async function liveScratch<T>(work: (path: string) => Promise<T>): Promise<T> {
  const path = await mkdtemp(join(tmpdir(), 'aiwg-source-live-'));
  try { return await work(path); } finally { await rm(path, { recursive: true, force: true }); }
}
export async function assertNoPlaintext(path: string, canaries: Set<string>): Promise<void> {
  const entries = await readdir(path, { withFileTypes: true });
  for (const entry of entries) {
    const name = join(path, entry.name), stat = await lstat(name);
    if (stat.isSymbolicLink()) throw new Error('Live scan refuses symlinks');
    if (stat.isDirectory()) await assertNoPlaintext(name, canaries);
    else if (stat.isFile()) {
      if (stat.size > 16 * 1024 * 1024) throw new Error('Live scan file bound exceeded');
      const bytes = await readFile(name);
      try { for (const canary of canaries) if (canary && bytes.includes(Buffer.from(canary))) throw new Error('Plaintext canary found in disposable files'); }
      finally { bytes.fill(0); }
    }
  }
}
export async function liveReport(phase: string, measurements: unknown) {
  const account = userInfo(), path = process.env.AIWG_TEST_KEY_SOURCE_REPORT_DIR;
  if (!account.username.startsWith('aiwg-source-') || process.platform !== 'linux') throw new Error('Use a disposable Linux aiwg-source-* account');
  if (!path || !path.startsWith(account.homedir + '/')) throw new Error('Supply a private AIWG_TEST_KEY_SOURCE_REPORT_DIR in the disposable account');
  checkedAncestors(path, account.uid, path);
  const body = { schemaVersion: 1, lane: process.env.AIWG_TEST_KEY_SOURCE, phase, at: new Date().toISOString(),
    runtime: process.version, qualificationEligible: false, independentCheck: false, measurements };
  await writeFile(join(path, `${process.env.AIWG_TEST_KEY_SOURCE}-${phase}.json`), JSON.stringify(body, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
