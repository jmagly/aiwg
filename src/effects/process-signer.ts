// One describe and one exact-byte sign per contained, bounded external signer process.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { signalChild } from '../process/signal-child.mjs';
import { randomUUID } from 'node:crypto';
import { EffectLedgerError } from './errors.js';
import { sha256Digest } from './identity.js';
import { assertSignerIdentity, type LedgerSigner, type LedgerSignerProvider } from './keys.js';
import type { HostProvider, HostTool } from './host-registry/schema-types.js';
import { assertProcessSignerTool, processSignerEnvironment } from './process-signer-tool.js';
import { trackSignerGroup } from './process-signer-lifecycle.js';
import { parseSignerLine, closedSignerObject as closed, signerBase64, PROCESS_SIGNER_ERRORS } from './process-signer-wire.js';
import { hardwareHelperArgs, openHardwareTerminal } from './hardware-terminal.js';
import { acquireHardwareLock, type HardwareUnlock } from './hardware-lock.js';
import { observeHardwareEvent, observeHardwareFailure, observeHardwareDuration } from './hardware-observation.js';
export type HardwareProvider = Extract<HostProvider, { kind: 'hardware' }>;
export type PluginProvider = Extract<HostProvider, { kind: 'plugin' }>;
export interface ProcessSignerOptions {
  tool: HostTool;
  hardware?: { module: HostTool; lane: 'approval' };
  cwd?: string;
  deadline?: number;
  operationTimeoutMs?: number;
  describeTimeoutMs?: number;
  signTimeoutMs?: number;
  preflight?(): Promise<void>;
}
const failure = (reason: string) => new EffectLedgerError('key-unavailable', `Process signer: ${reason}`, `process-signer-${reason.toLowerCase()}`);
export function processSignerProvider(record: PluginProvider | HardwareProvider, input: ProcessSignerOptions): LedgerSignerProvider {
  const provider = structuredClone(record), tool = structuredClone(input.tool), options = { ...input, hardware: input.hardware ? structuredClone(input.hardware) : undefined };
  const hardware = provider.kind === 'hardware';
  const args = hardware ? (options.hardware ? hardwareHelperArgs(tool, options.hardware.module) : []) : provider.args;
  const config = hardware ? { serial: provider.serial, slot: provider.slot, protocol: provider.protocol,
    maxMessageBytes: provider.maxMessageBytes, pinPolicy: provider.pinPolicy, touchPolicy: provider.touchPolicy, publicSpkiDer: provider.publicSpkiDer, terminalFd: 3 } : {};
  const preflight = async () => {
    if (process.platform === 'win32') throw new Error('Signing on Windows is not supported yet. See https://github.com/jmagly/aiwg/issues/5034.');
    if (process.platform !== 'linux') throw failure('PLATFORM_UNSUPPORTED');
    if (hardware) {
      if (options.hardware?.lane !== 'approval') throw failure('APPROVAL_LANE_REQUIRED');
      if (provider.interaction !== 'required' || provider.pinPolicy !== 'always' || provider.touchPolicy !== 'always'
        || !/^[0-9]{1,16}$/.test(provider.serial) || !/^(9a|9c|9d|9e|8[2-9a-f]|9[0-5])$/.test(provider.slot)) throw failure('POLICY_MISMATCH');
      assertProcessSignerTool(options.hardware.module, '/', false);
    } else if (provider.interaction !== 'none') throw failure('INTERACTION_REQUIRED');
    if (provider.protocol !== 'aiwg-signer.v1' || !Number.isSafeInteger(provider.maxMessageBytes)
      || provider.maxMessageBytes < 1 || provider.maxMessageBytes > 1024 || tool.id !== provider.toolRef
      || args.length > 32 || args.some(arg => typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg))) throw failure('CONFIGURATION');
    assertProcessSignerTool(tool, options.cwd ?? '/');
    await options.preflight?.();
  };
  return { name: 'host-process-signer', preflight, async load({ signal } = {}): Promise<LedgerSigner> {
    const operationStarted = Date.now();
    const deadline = Math.min(Date.now() + Math.min(hardware ? 90_000 : 20_000, Math.max(0, options.operationTimeoutMs ?? (hardware ? 90_000 : 20_000))), options.deadline ?? Infinity);
    const workDeadline = deadline - 2000;
    if (signal?.aborted) throw failure('CANCELLED');
    // A stuck registry preflight cannot extend the operation budget.
    let preflightTimer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([preflight(), new Promise<never>((_, reject) => {
      preflightTimer = setTimeout(() => reject(failure('TIMEOUT')), Math.max(0, workDeadline - Date.now()));
    })]); } finally { clearTimeout(preflightTimer); }
    if (signal?.aborted) throw failure('CANCELLED');
    if (Date.now() >= workDeadline) throw failure('TIMEOUT');
    let unlock: HardwareUnlock | undefined, terminal: ReturnType<typeof openHardwareTerminal> | undefined;
    let child!: ChildProcessWithoutNullStreams;
    try {
      if (hardware) { unlock = acquireHardwareLock(provider.serial); terminal = openHardwareTerminal(tool, args); }
      if (Date.now() >= workDeadline) throw failure('TIMEOUT');
      child = spawn(tool.path, args, { cwd: options.cwd ?? '/', env: processSignerEnvironment(),
        detached: !hardware, shell: false, stdio: terminal ? ['pipe', 'pipe', 'pipe', terminal.fd, unlock!.fd] : ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
      if (!child.pid) { child.on('error', () => {}); throw failure('UNAVAILABLE'); }
      if (hardware) unlock!.transfer(child.pid);
    } catch (error) { signalChild(child, 'SIGKILL'); try { terminal?.close(); } finally { unlock?.(); } throw error; }
    const release = () => { const done = unlock; unlock = undefined; try { terminal?.close(done?.owned() ?? false); } finally { done?.(); if (hardware) observeHardwareDuration(Date.now() - operationStarted); } };
    const group = trackSignerGroup(child, hardware ? 450 : 900, release, hardware);
    type State = 'describe' | 'ready' | 'preparing' | 'sign' | 'success' | 'cancelled' | 'closed';
    let state: State = 'describe', currentId = randomUUID(), cancelId: string | undefined;
    let buffer = Buffer.alloc(0), stdout = 0, stderr = 0, error: Error | undefined, signature: Buffer | undefined;
    let resolveWait: ((value: any) => void) | undefined, rejectWait: ((error: Error) => void) | undefined;
    let phaseTimer: ReturnType<typeof setTimeout> | undefined, cleaning: Promise<void> | undefined;
    let rejectFault!: (error: Error) => void;
    const fault = new Promise<never>((_, reject) => { rejectFault = reject; });
    void fault.catch(() => {});
    const boundedPreflight = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([preflight(), fault, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(failure('TIMEOUT')), Math.max(0, workDeadline - Date.now()));
      })]); } finally { clearTimeout(timer); }
    };
    const signals = new Set<AbortSignal>();
    const detach = () => { clearTimeout(lifecycleTimer); clearTimeout(phaseTimer); for (const s of signals) s.removeEventListener('abort', abort); };
    const send = (message: object) => {
      const line = Buffer.from(JSON.stringify(message) + '\n');
      if (line.length > 16384) throw failure('MESSAGE_TOO_LARGE');
      child.stdin.write(line, () => {});
    };
    const stop = () => {
      if (!cleaning) cleaning = group.stop(() => {
        try { cancelId = randomUUID(); send({ v: 1, id: cancelId, op: 'cancel', requestId: currentId }); } catch { /* Best effort only. */ }
      }).finally(() => { detach(); try { release(); } catch { /* Refusal already discarded the result. */ } });
      return cleaning;
    };
    const refuse = (reason: string) => {
      if (error) return;
      if (hardware) observeHardwareFailure(reason);
      state = 'cancelled'; error = failure(reason); clearTimeout(phaseTimer); rejectFault(error);
      rejectWait?.(error); rejectWait = undefined; resolveWait = undefined;
      void stop();
    };
    const abort = () => refuse('CANCELLED');
    const attach = (s?: AbortSignal) => {
      if (!s || signals.has(s)) return;
      signals.add(s); s.addEventListener('abort', abort, { once: true }); if (s.aborted) abort();
    };
    const lifecycleTimer = setTimeout(() => refuse('TIMEOUT'), Math.max(0, workDeadline - Date.now()));
    const wait = (ms: number) => new Promise<any>((resolve, reject) => {
      if (error) { reject(error); return; }
      resolveWait = resolve; rejectWait = reject;
      phaseTimer = setTimeout(() => refuse('TIMEOUT'), Math.max(0, Math.min(ms, workDeadline - Date.now())));
    });
    const deliver = (value: any) => { clearTimeout(phaseTimer); const resolve = resolveWait; resolveWait = undefined; rejectWait = undefined; resolve?.(value); };
    child.on('error', () => refuse('UNAVAILABLE'));
    child.stdin.on('error', () => refuse('UNAVAILABLE'));
    child.stdout.on('error', () => refuse('UNAVAILABLE'));
    child.stderr.on('error', () => refuse('UNAVAILABLE'));
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.length; if (stderr > 16384) refuse('OUTPUT_LIMIT'); });
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.length;
      if (stdout > 65536) { refuse('OUTPUT_LIMIT'); return; }
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start), end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(start, end);
        const limit = state === 'describe' ? 4096 : 65536;
        if (buffer.length + part.length + 1 > limit) { refuse('OUTPUT_LIMIT'); return; }
        buffer = Buffer.concat([buffer, part]);
        if (newline < 0) break;
        const line = buffer; buffer = Buffer.alloc(0); start = newline + 1;
        try {
          const message = parseSignerLine(line);
          if (!closed(message, message?.ok === true ? ['v', 'id', 'ok', 'result'] : ['v', 'id', 'ok', 'error']) || message.v !== 1) throw failure('MALFORMED');
          if (state === 'cancelled') {
            if (message.id === cancelId && message.ok === true && closed(message.result, ['cancelled']) && message.result.cancelled === true) cancelId = undefined;
            continue; // Cancellation never accepts a late signature.
          }
          if (!['describe', 'sign'].includes(state) || message.id !== currentId) throw failure('MALFORMED');
          if (message.ok === false) {
            if (!closed(message.error, ['code']) || !PROCESS_SIGNER_ERRORS.includes(message.error.code)) throw failure('MALFORMED');
            refuse(message.error.code); return;
          }
          if (message.ok !== true) throw failure('MALFORMED');
          const result = message.result;
          if (state === 'describe') {
            if (!closed(result, ['algorithm', 'keyid', 'publicKey', 'interaction', 'maxMessageBytes'])
              || result.algorithm !== 'ed25519' || result.publicKey !== provider.publicSpkiDer || result.keyid !== sha256Digest(Buffer.from(provider.publicSpkiDer, 'base64'))
              || result.interaction !== provider.interaction || !Number.isSafeInteger(result.maxMessageBytes)
              || result.maxMessageBytes < 1 || result.maxMessageBytes > provider.maxMessageBytes) throw failure('KEY_MISMATCH');
            state = 'ready'; deliver(result);
          } else {
            if (!closed(result, ['keyid', 'signature']) || result.keyid !== sha256Digest(Buffer.from(provider.publicSpkiDer, 'base64'))) throw failure('MALFORMED');
            signature = signerBase64(result.signature, 64); state = 'success'; child.stdin.end();
            // Keep the sign timeout running until EOF and clean exit.
          }
        } catch { refuse('MALFORMED'); return; }
      }
    });
    child.once('close', (code, exitSignal) => {
      if (state !== 'success' || code !== 0 || exitSignal || buffer.length) { refuse('UNCLEAN_EXIT'); return; }
      group.killGroup(); // End every inherited terminal owner before restoring echo.
      try { release(); } catch { refuse('TERMINAL_RESTORE_FAILED'); return; }
      state = 'closed'; detach(); group.forget(); deliver(signature);
    });
    attach(signal);
    let descriptor: any;
    try {
      const reply = wait(Math.min(5000, options.describeTimeoutMs ?? 5000));
      send({ v: 1, id: currentId, op: 'describe', config: hardware ? { ...config, terminalPgid: terminal!.pgid, lockPath: unlock!.path, deadlineMs: workDeadline } : config });
      descriptor = await reply;
      if (error) throw error;
    } catch (e) { await stop(); throw e; }
    const signer: LedgerSigner = {
      keyid: descriptor.keyid, publicKey: descriptor.publicKey, algorithm: 'ed25519', interaction: provider.interaction, maxMessageBytes: descriptor.maxMessageBytes,
      async sign(inputBytes, { signal: signSignal } = {}) {
        const bytes = Buffer.from(inputBytes);
        try {
          if (error) throw error;
          if (state !== 'ready') throw failure('STATE');
          if (bytes.length > descriptor.maxMessageBytes) { refuse('MESSAGE_TOO_LARGE'); throw error; }
          attach(signSignal); if (error) throw error;
          state = 'preparing';
          await boundedPreflight();
          if (error) throw error;
          assertProcessSignerTool(tool, options.cwd ?? '/');
          terminal?.check();
          if (Date.now() >= workDeadline) throw failure('TIMEOUT');
          if (hardware && !unlock?.owned()) throw failure('CANCELLED');
          state = 'sign'; currentId = randomUUID();
          const reply = wait(Math.min(hardware ? 60000 : 10000, options.signTimeoutMs ?? (hardware ? 60000 : 10000)));
          if (hardware) observeHardwareEvent('tokenSigns');
          send({ v: 1, id: currentId, op: 'sign', keyid: descriptor.keyid, bytes: bytes.toString('base64'), interactionAllowed: hardware });
          const signed = await reply;
          await boundedPreflight();
          if (Date.now() >= workDeadline) throw failure('TIMEOUT');
          if ([...signals].some(s => s.aborted)) throw failure('CANCELLED');
          return signed;
        } catch (e) { if (state === 'closed') throw e; if (!error) refuse('REFUSED'); await stop(); throw e; }
      },
      async dispose() { if (state === 'closed') return; if (!error) refuse('CANCELLED'); await stop(); },
    };
    try { assertSignerIdentity(signer, { keyid: sha256Digest(Buffer.from(provider.publicSpkiDer, 'base64')), publicKey: provider.publicSpkiDer }); }
    catch (e) { refuse('KEY_MISMATCH'); await stop(); throw e; }
    return signer;
  } };
}
