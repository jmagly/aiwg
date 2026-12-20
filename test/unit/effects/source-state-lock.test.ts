// Bitwarden state exclusion survives SIGKILL and never steals from a live owner.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { registeredKeySource } from '../../../src/effects/registered-key-sources.js';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { manager } from '../../fixtures/effects/key-source-inputs.js';
import { emptyRegistry } from '../../../src/effects/host-registry/operation.js';
import type { KeySourceInputs } from '../../../src/effects/key-sources.js';
import type { Session } from '../../../src/effects/host.js';
const state = vi.hoisted(() => ({ view: null as any }));
vi.mock('../../../src/security/trust-host-read.mjs', () => ({ readPublicHostContext: () => state.view }));
vi.mock('../../../src/effects/host-registry/source-qualification.js', async importOriginal => ({ ...await importOriginal<typeof import('../../../src/effects/host-registry/source-qualification.js')>(), assertSourceQualification: () => {} }));
// Capture only the production IO adapter: the real owner lease still runs below.
vi.mock('../../../src/effects/key-sources.js', async importOriginal => ({ ...await importOriginal<typeof import('../../../src/effects/key-sources.js')>(), keySourceProvider: (_provider: unknown, io: unknown) => io }));
it('L3 reclaims a crashed state owner; a live owner remains exclusive and cancellable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bw-state-crash-'));
  const restore = installHostRegistryUnitAccount(directory, undefined, { allowTmpfs: true });
  const provider = { ...manager('bitwarden'), stateDir: directory } as any;
  state.view = { digest: 'fixture-generation', registry: emptyRegistry() }; state.view.registry.providers = [provider];
  const io = registeredKeySource(provider, { projectDir: directory, env: {} } as Session, state.view.digest, true) as unknown as KeySourceInputs;
  const withState = <T>(signal: AbortSignal, work: () => Promise<T>) => io.withStateLock(directory, signal, work);
  const lock = join(directory, '.aiwg-signing-read.lock');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../fixtures/effects/source-state-owner.mjs', import.meta.url)), lock], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const deadline = AbortSignal.timeout(3000);
  try {
    const [ready] = await once(child, 'message', { signal: deadline }); expect(ready.ready).toBe(true);
    const cancel = new AbortController(); let entered = false;
    const waiting = withState(cancel.signal, async () => { entered = true; });
    setTimeout(() => cancel.abort(), 40);
    await expect(waiting).rejects.toMatchObject({ reason: 'source-cancelled' });
    expect(entered).toBe(false);
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
    let calls = 0;
    await withState(deadline, async () => { calls++; });
    await withState(deadline, async () => { calls++; });
    expect(calls).toBe(2);
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
    restore(); await rm(directory, { recursive: true, force: true });
  }
});
