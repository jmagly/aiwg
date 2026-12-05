import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileDecisionReceiptStore, decisionInvocationFingerprint } from '../../../src/decision/receipts.js';
import { evaluateDecisionRuleset } from '../../../src/decision/evaluate.js';
import { artifactPin } from '../../../src/decision/validate.js';
import type { DecisionReceiptStore } from '../../../src/decision/types.js';
import { adapter, request } from './receipts-helper.js';

const temp: string[] = [];
afterEach(async () => { await Promise.all(temp.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

describe('REC-ATOMIC store conformance', () => {
  it('elects exactly one owner across two processes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-process-'));
    temp.push(directory);
    const key = randomBytes(32).toString('hex');
    const start = () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/decision/receipt-process.mjs', directory, key, 'process-race'],
        { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let errors = '';
      let ready!: () => void;
      const initialized = new Promise<void>(resolve => { ready = resolve; });
      child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('ready\n')) ready(); });
      child.stderr.on('data', chunk => { errors += String(chunk); });
      const result = new Promise<{ owner: boolean; revision: number }>((resolve, reject) => {
        child.once('error', reject);
        // close follows exit only after stdout/stderr have drained.
        child.once('close', code => {
          if (code !== 0) { reject(new Error(errors || `exit ${code}`)); return; }
          try { resolve(JSON.parse(output.trim().split('\n').at(-1)!) as { owner: boolean; revision: number }); }
          catch (error) { reject(error); }
        });
      });
      return { child, initialized, result };
    };
    const a = start();
    const b = start();
    await Promise.all([a.initialized, b.initialized]);
    a.child.stdin.write('go\n');
    b.child.stdin.write('go\n');
    const results = await Promise.all([a.result, b.result]);
    expect(results.map(result => result.owner).sort()).toEqual([false, true]);
    expect(results.map(result => result.revision)).toEqual([1, 1]);
  });

  it('allows one owner while another writer pauses before atomic publication', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-paused-writer-'));
    temp.push(directory);
    const key = randomBytes(32);
    let entered!: () => void;
    let release!: () => void;
    const paused = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = new FileDecisionReceiptStore(directory, { integrityKey: key,
      onPublish: async stage => { if (stage === 'before-link') { entered(); await gate; } } });
    const second = new FileDecisionReceiptStore(directory, { integrityKey: key });
    const fingerprint = `sha256:${'a'.repeat(64)}`;
    const pending = first.acquire('paused', 'project', fingerprint);
    await paused;
    const winner = await second.acquire('paused', 'project', fingerprint);
    release();
    const loser = await pending;
    expect(winner.owner).toBe(true);
    expect(loser.owner).toBe(false);
    expect(loser.receipt).toEqual(winner.receipt);
  });

  it.each(['before-link', 'after-link'] as const)('recovers after SIGKILL at %s publication', async stage => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-publish-crash-'));
    temp.push(directory);
    const key = randomBytes(32);
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/decision/receipt-process.mjs',
      directory, key.toString('hex'), `publish-${stage}`, `publish-hold-${stage}`],
    { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let ready!: () => void;
    let published!: () => void;
    const isReady = new Promise<void>(resolve => { ready = resolve; });
    const didPublish = new Promise<void>(resolve => { published = resolve; });
    child.stdout.on('data', chunk => {
      output += String(chunk);
      if (output.includes('ready\n')) ready();
      if (output.includes(`publish-${stage}\n`)) published();
    });
    await isReady;
    child.stdin.write('go\n');
    await didPublish;
    child.kill('SIGKILL');
    await new Promise<void>(resolve => child.once('exit', () => resolve()));
    const store = new FileDecisionReceiptStore(directory, { integrityKey: key });
    const acquisition = await store.acquire(`publish-${stage}`, 'project', `sha256:${'a'.repeat(64)}`);
    expect(acquisition.owner).toBe(stage === 'before-link');
    expect(acquisition.receipt.state).toBe('acquired');
  });

  it('retains a dispatched receipt after its owner process is killed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-crash-'));
    temp.push(directory);
    const key = randomBytes(32);
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/decision/receipt-process.mjs', directory, key.toString('hex'), 'crash', 'dispatch'],
      { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let ready!: () => void;
    let dispatched!: () => void;
    const isReady = new Promise<void>(resolve => { ready = resolve; });
    const didDispatch = new Promise<void>(resolve => { dispatched = resolve; });
    child.stdout.on('data', chunk => {
      output += String(chunk);
      if (output.includes('ready\n')) ready();
      if (output.includes('dispatched\n')) dispatched();
    });
    await isReady;
    child.stdin.write('go\n');
    await didDispatch;
    child.kill('SIGKILL');
    await new Promise<void>(resolve => child.once('exit', () => resolve()));
    const restarted = new FileDecisionReceiptStore(directory, { integrityKey: key });
    const receipt = await restarted.acquire('crash', 'project', `sha256:${'a'.repeat(64)}`);
    expect(receipt.owner).toBe(false);
    expect(receipt.receipt.state).toBe('dispatched');
    expect(receipt.receipt.revision).toBe(2);
  });

  it('survives a real process kill and restart at every receipt state', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-process-matrix-'));
    temp.push(directory);
    const key = randomBytes(32);
    const reopen = () => new FileDecisionReceiptStore(directory, { integrityKey: key });
    async function crashAt(invocationId: string, state: string): Promise<void> {
      const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/decision/receipt-process.mjs',
        directory, key.toString('hex'), invocationId, 'transition', state],
      { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let errors = '';
      let ready!: () => void;
      let transitioned!: () => void;
      const isReady = new Promise<void>(resolve => { ready = resolve; });
      const didTransition = new Promise<void>(resolve => { transitioned = resolve; });
      child.stdout.on('data', chunk => {
        output += String(chunk);
        if (output.includes('ready\n')) ready();
        if (output.includes(`\n${state}\n`)) transitioned();
      });
      child.stderr.on('data', chunk => { errors += String(chunk); });
      await isReady;
      child.stdin.write('go\n');
      await didTransition;
      child.kill('SIGKILL');
      await new Promise<void>(resolve => child.once('exit', () => resolve()));
      expect(errors).toBe('');
      expect((await reopen().read(invocationId, 'project'))?.state).toBe(state);
    }
    for (const state of ['acquired', 'dispatched', 'remote-handle-known', 'observation-received', 'composed', 'completed']) {
      await crashAt('matrix', state);
    }
    await crashAt('failed-branch', 'acquired');
    await crashAt('failed-branch', 'failed');
    await crashAt('uncertain-branch', 'acquired');
    await crashAt('uncertain-branch', 'execution-uncertain');
  }, 30_000);

  it('restarts the evaluator after each killed state without duplicate remote dispatch', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-receipt-evaluator-restart-'));
    temp.push(directory);
    const key = randomBytes(32);
    const store = new FileDecisionReceiptStore(directory, { integrityKey: key });
    for (const state of ['acquired', 'dispatched', 'remote-handle-known', 'observation-received', 'composed', 'completed']) {
      const invocationId = `restart-${state}`;
      const worker = adapter();
      const base = request(store, worker, invocationId);
      const fingerprint = decisionInvocationFingerprint({ invocationId, value: base.input,
        definitions: base.ruleset.spec.evaluations.map(item => item.decision),
        ruleset: artifactPin(base.ruleset), binding: artifactPin(base.binding) });
      const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/decision/receipt-process.mjs',
        directory, key.toString('hex'), invocationId, 'transition', state, fingerprint],
      { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let ready!: () => void;
      let transitioned!: () => void;
      const isReady = new Promise<void>(resolve => { ready = resolve; });
      const didTransition = new Promise<void>(resolve => { transitioned = resolve; });
      child.stdout.on('data', chunk => {
        output += String(chunk);
        if (output.includes('ready\n')) ready();
        if (output.includes(`\n${state}\n`)) transitioned();
      });
      await isReady;
      child.stdin.write('go\n');
      await didTransition;
      child.kill('SIGKILL');
      await new Promise<void>(resolve => child.once('exit', () => resolve()));
      const restarted: DecisionReceiptStore = { read: store.read.bind(store), acquire: store.acquire.bind(store),
        compareAndSwap: store.compareAndSwap.bind(store), waitForTerminal: async () => { throw new Error('owner terminated'); } };
      const result = await evaluateDecisionRuleset({ ...base, receiptStore: restarted, receiptProjectId: 'project' });
      if (state === 'completed') expect(result).toEqual((await store.read(invocationId, 'project'))?.result);
      else expect(result.spec.reason, state).toBe('execution-uncertain');
      expect(vi.mocked(worker.evaluate)).not.toHaveBeenCalled();
    }
  }, 30_000);

});
