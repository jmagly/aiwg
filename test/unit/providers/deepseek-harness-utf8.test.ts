import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DshJsonRpcClient, DSH_MAX_FRAME_BYTES, DSH_MAX_OUTPUT_BYTES, runDshHeadless } from '../../../tools/providers/deepseek-harness-transport.mjs';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs/promises', async original => ({
  ...await original<typeof import('node:fs/promises')>(),
  readFile: vi.fn(async () => Buffer.from('fixture patch')),
}));

const options = {
  cwd: '/fixture', dshHome: '/fixture/home', projectPatch: '/fixture/project.yml',
  routePatch: '/fixture/route.yml', version: '0.1.3-alpha.1', timeoutMs: 1_000,
};

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    exitCode: null as number | null, signalCode: null, killed: false,
  });
  mocks.spawn.mockReturnValue(child);
  return child;
}

function split(text: string, character: string, offset: number): Buffer[] {
  const bytes = Buffer.from(text);
  const cut = bytes.indexOf(Buffer.from(character)) + offset;
  return [bytes.subarray(0, cut), bytes.subarray(cut)];
}

const splits = ['é', '€', '🙂'].flatMap(character =>
  Array.from({ length: Buffer.byteLength(character) - 1 }, (_, index) => [character, index + 1] as const));

afterEach(() => vi.clearAllMocks());

describe('DeepSeek Harness streaming UTF-8 (#4891)', () => {
  it.each(splits)('onData preserves %s split at byte %i', (character, offset) => {
    const child = fakeChild();
    const client = new DshJsonRpcClient(options);
    client.start();
    const text = `left${character}right`;
    const frame = JSON.stringify({ jsonrpc: '2.0', method: 'session.event', params: { text } }) + '\n';
    for (const chunk of split(frame, character, offset)) child.stdout.emit('data', chunk);
    child.stdout.emit('end');
    child.stderr.emit('end');
    expect(client.notifications[0].params.text).toBe(text);
    expect(client.outputBytes).toBe(Buffer.byteLength(frame));
  });

  it.each(splits)('bounded capture preserves %s split at byte %i on both streams', async (character, offset) => {
    const child = fakeChild();
    const operation = runDshHeadless({ ...options, prompt: 'fixture' });
    const text = `left${character}right`;
    for (const stream of [child.stdout, child.stderr]) {
      for (const chunk of split(text, character, offset)) stream.emit('data', chunk);
      stream.emit('end');
    }
    child.emit('close', 0, null);
    await expect(operation).resolves.toMatchObject({ stdout: text, stderr: text });
  });

  it('counts pending UTF-8 bytes against the raw frame limit', () => {
    const client = new DshJsonRpcClient(options);
    client.abort = vi.fn();
    client.onData(Buffer.alloc(DSH_MAX_FRAME_BYTES - 1, 0x61));
    client.onData(Buffer.from([0xf0]));
    expect(client.abort).not.toHaveBeenCalled();
    client.onData(Buffer.from([0x9f]));
    expect(client.abort).toHaveBeenCalledWith(expect.objectContaining({ message: 'DeepSeek Harness JSON-RPC frame limit exceeded' }));
    expect(client.outputBytes).toBe(DSH_MAX_FRAME_BYTES + 1);
  });

  it('enforces the aggregate capture limit across both raw streams', async () => {
    const child = fakeChild();
    const operation = runDshHeadless({ ...options, prompt: 'fixture' });
    // Mark the fake child exited so overflow takes the bounded teardown path.
    child.exitCode = 0;
    child.stdout.emit('data', Buffer.alloc(DSH_MAX_OUTPUT_BYTES / 2, 0x61));
    child.stderr.emit('data', Buffer.alloc(DSH_MAX_OUTPUT_BYTES / 2, 0x62));
    child.stdout.emit('data', Buffer.from([0xf0]));
    await expect(operation).rejects.toThrow('DeepSeek Harness aggregate output limit exceeded');
  });

  it('flushes incomplete final bytes on both captured streams', async () => {
    const child = fakeChild();
    const operation = runDshHeadless({ ...options, prompt: 'fixture' });
    for (const stream of [child.stdout, child.stderr]) {
      stream.emit('data', Buffer.from([0xe2, 0x82]));
      stream.emit('end');
    }
    child.emit('close', 0, null);
    await expect(operation).resolves.toMatchObject({ stdout: '�', stderr: '�' });
  });

  it('keeps independent SDK decoders and flushes an incomplete stdout frame', () => {
    const child = fakeChild();
    const client = new DshJsonRpcClient(options);
    client.start();
    child.stdout.emit('data', Buffer.from([0xe2, 0x82]));
    child.stderr.emit('data', Buffer.from('é'));
    child.stdout.emit('end');
    child.stderr.emit('end');
    expect(client.buffer).toBe('�');
    expect(client.stderr).toBe('é');
    expect(client.outputBytes).toBe(4);
  });
});
