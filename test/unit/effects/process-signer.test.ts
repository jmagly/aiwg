// T07: actual child protocol failures never produce a verified signature.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { BoundedDecisionTraceExporter } from '../../../src/decision/telemetry/exporter.js';
import { signVerifiedBytes, type LedgerSigner } from '../../../src/effects/keys.js';
import { PROCESS_SIGNER_ERRORS } from '../../../src/effects/process-signer-wire.js';
import { processFixture } from './process-signer-helpers.js';
let fixture: ReturnType<typeof processFixture>;
const handles: LedgerSigner[] = [];
beforeEach(() => { fixture = processFixture(); });
afterEach(async () => { await Promise.all(handles.splice(0).map(handle => handle.dispose())); fixture.cleanup(); });
const load = async (mode = 'good') => { const signer = await fixture.provider(mode).load(); handles.push(signer); return signer; };
it('allows describe then one sign and requires EOF and exit zero', async () => {
  const signer = await load();
  expect(await signVerifiedBytes(signer, Buffer.from('exact\0é\n'), signer)).toMatch(/=$/);
  await expect(signer.sign(Buffer.from('twice'))).rejects.toThrow('STATE');
});
it.each(['bad-json', 'duplicate', 'escaped-duplicate', 'bad-utf8', 'eof', 'unsolicited',
  'unknown-error', 'wrong-key', 'spki-only', 'unknown-field', 'wrong-id', 'raise-cap'])(
  'refuses describe mode %s', async mode => { await expect(load(mode)).rejects.toThrow(/Process signer/); }, 10000);
it.each(['wrong-signature', 'bad-base64', 'extra-output', 'nonzero', 'stdout-overflow'])(
  'refuses sign mode %s', async mode => {
    const signer = await load(mode);
    await expect(signVerifiedBytes(signer, Buffer.from('bytes'), signer)).rejects.toThrow();
  }, 10000);
it('checks the registered and lowered message caps before dispatch', async () => {
  const signer = await load();
  await expect(signer.sign(Buffer.alloc(1025))).rejects.toThrow('MESSAGE_TOO_LARGE');
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false);
  const lower = await load('lower-cap');
  expect(lower.maxMessageBytes).toBe(32);
  await expect(lower.sign(Buffer.alloc(33))).rejects.toThrow('MESSAGE_TOO_LARGE');
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false);
});
it('marks cancellation before accepting an ack or a late signature', async () => {
  const signer = await load('late'), abort = new AbortController();
  const result = signer.sign(Buffer.from('late bytes'), { signal: abort.signal });
  await new Promise(resolve => setTimeout(resolve, 100)); abort.abort();
  await expect(result).rejects.toThrow('CANCELLED');
  expect(readFileSync(join(fixture.directory, 'cancelled'), 'utf8')).toBe('true');
});
it('does not expose helper error text or parent secrets in metadata and child environment', async () => {
  const names = ['PIN', 'TOKEN', 'SECRET', 'REQUEST_CANARY'];
  const saved = names.map(name => process.env[name]);
  const logs = ['debug', 'log', 'info', 'warn', 'error'].map(name => vi.spyOn(console, name as 'log').mockImplementation(() => {}));
  const telemetry = vi.spyOn(BoundedDecisionTraceExporter.prototype, 'offer');
  try {
    for (const name of names) process.env[name] = `canary-${name}-never-forward`;
    const signer = await load('canary');
    await signVerifiedBytes(signer, Buffer.from('protocol-only-request'), signer);
    const observation = JSON.parse(readFileSync(join(fixture.directory, 'observation.json'), 'utf8'));
    expect(Object.keys(observation.env).sort()).toEqual(['HOME', 'LC_ALL']);
    expect(observation.message.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Object.keys(observation.message).sort()).toEqual(['bytes', 'id', 'interactionAllowed', 'keyid', 'op', 'v']);
    for (const name of names) expect(JSON.stringify(observation) + JSON.stringify(signer)).not.toContain(process.env[name]);
    expect(JSON.stringify(observation.argv) + JSON.stringify(observation.env) + JSON.stringify(signer)).not.toContain('protocol-only-request');
    const unrelated = await load('canary');
    await signVerifiedBytes(unrelated, Buffer.from('unrelated'), unrelated);
    expect(readFileSync(join(fixture.directory, 'observation.json'), 'utf8')).not.toContain('protocol-only-request');
    await expect(load('unknown-error')).rejects.toThrow('MALFORMED');
    const checkpoint = execFileSync(process.execPath, [resolve('test/fixtures/effects/signer-checkpoint-probe.mjs'),
      resolve('tools/ralph-external/checkpoint-manager.mjs'), fixture.directory],
    { env: { ...childTempEnv(), HOME: fixture.directory, LC_ALL: 'C' }, timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const publicOutput = JSON.stringify([logs.map(log => log.mock.calls), telemetry.mock.calls, JSON.parse(checkpoint)]);
    for (const name of names) expect(publicOutput).not.toContain(process.env[name]);
    expect(publicOutput).not.toContain('protocol-only-request');
    expect(publicOutput).not.toContain(Buffer.from('protocol-only-request').toString('base64'));
  } finally { telemetry.mockRestore(); logs.forEach(log => log.mockRestore()); names.forEach((name, index) => { if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; }); }
});

it.each(['duplicate-response', 'out-of-order'])('invalidates the operation on %s, even across chunk boundaries', async mode => {
  await expect((async () => { const signer = await load(mode); await signVerifiedBytes(signer, Buffer.from('never accepted'), signer); })()).rejects.toThrow();
});

it.each(PROCESS_SIGNER_ERRORS)('accepts only the closed helper error code %s', async code => {
  await expect(load(`error-${code}`)).rejects.toThrow(`Process signer: ${code}`);
}, 10000);
it('bounds describe and discards drained stderr without exposing helper text', async () => {
  await expect(fixture.provider('slow-describe', { describeTimeoutMs: 100 }).load()).rejects.toThrow('TIMEOUT');
  const signer = await load('stderr-canary');
  await expect(signVerifiedBytes(signer, Buffer.from('stderr ignored'), signer)).resolves.toMatch(/=$/);
});

it('never dispatches two signs when callers race during asynchronous preflight', async () => {
  const signer = await load();
  const results = await Promise.allSettled([signer.sign(Buffer.from('one')), signer.sign(Buffer.from('two'))]);
  expect(results.every(result => result.status === 'rejected')).toBe(true);
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false);
});

it.each(['second-sign-response', 'sign-keyid'])('refuses %s specifically as MALFORMED', async mode => {
  const signer = await load(mode);
  await expect(signer.sign(Buffer.from('bytes'))).rejects.toThrow('Process signer: MALFORMED');
});
it('refuses a partial line after success at close', async () => {
  const signer = await load('partial-after-success');
  await expect(signer.sign(Buffer.from('bytes'))).rejects.toThrow('Process signer: UNCLEAN_EXIT');
});
it.each(['oversize', 'stderr-overflow'])('refuses %s for OUTPUT_LIMIT before the deadline', async mode => {
  await expect(fixture.provider(mode, { operationTimeoutMs: 12000, describeTimeoutMs: 8000 }).load())
    .rejects.toThrow('Process signer: OUTPUT_LIMIT');
}, 15000);
