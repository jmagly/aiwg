// Exercise the shared administrative gate using synthetic native grants and detached stdin.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repoAccessHandler } from '../../../../src/cli/handlers/repo-access.js';
import { readAiwgConfig, writeAiwgConfig } from '../../../../src/config/aiwg-config.js';
import { requireAdministrativeAction } from '../../../../src/policy/admin-action.js';
import { adminConsumerFixture, nativeAdminApproval } from '../../../helpers/admin-consumers.js';
import * as environment from '../../../../src/cli/env.js';
import * as prompts from '../../../../src/cli/prompt-utils.js';
import { installAuthorizationRoot } from '../../../fixtures/effects/authorization-trust.js';
import { loadHitlLayers } from '../../../../src/policy/hitl-config.js';

const roots: string[] = [];
const frameworkRoot = resolve(import.meta.dirname, '../../../..');
const add = ['add', '--path', './child', '--name', 'child', '--allow', 'read,write,push,destructive'];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(enabled = true) {
  const f = await adminConsumerFixture(roots, enabled);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(environment, 'isInteractive').mockReturnValue(false);
  const consent = vi.spyOn(prompts, 'askConsent');
  const run = (args: string[]) => repoAccessHandler.execute({ args, rawArgs: ['repo-access', ...args], cwd: f.project, frameworkRoot });
  const preview = async (args = add) => {
    const result = await run([...args, '--dry-run']);
    expect(result.exitCode, result.message).toBe(0);
    return JSON.parse(String(log.mock.calls.at(-1)![0]));
  };
  return { ...f, run, preview, consent, log, file: join(f.project, '.aiwg/aiwg.config') };
}

describe('repo-access shared administrative authorization (#4980)', () => {
  it.each(['--grant', '--authorize'])('consumes native confirmation through %s and exposes the receipt', async selector => {
    const f = await fixture(); const before = await readFile(f.file, 'utf8');
    expect((await f.run(add)).exitCode).toBe(1);
    expect(await readFile(f.file, 'utf8')).toBe(before);
    const review = await f.preview();
    expect(review.action.category).toBe('admin.policy.write');
    expect(review.action.resources).toEqual(['.aiwg/aiwg.config']);
    const approved = await nativeAdminApproval(f.project, review.action);
    expect(await f.run([...add, selector, selector === '--grant' ? approved.grantId : review.inputDigest])).toMatchObject({ exitCode: 0 });
    const config = await readAiwgConfig(f.project);
    expect(config?.repos?.[0].approval).toMatchObject({ method: 'administrative', inputDigest: review.inputDigest,
      receipt: { effectId: expect.any(String), file: expect.any(String) } });
    expect((await loadHitlLayers(f.project)).layers).toHaveLength(1);
    expect((await f.run(['explain', '--path', './child'])).exitCode).toBe(0);
    expect(f.log.mock.calls.flat().join('\n')).toContain('"method":"administrative"');
    expect(f.consent).not.toHaveBeenCalled();
    await expect(requireAdministrativeAction(f.project, review.action.category, review.inputDigest,
      review.action.resources, { grantId: approved.grantId })).rejects.toThrow('already-used');
  });

  it('rejects a digest alone and grants bound to a different candidate', async () => {
    const f = await fixture(); const before = await readFile(f.file, 'utf8');
    const review = await f.preview();
    expect((await f.run([...add, '--authorize', review.inputDigest])).exitCode).toBe(1);
    const approved = await nativeAdminApproval(f.project, review.action);
    expect((await f.run([...add, '--notes', 'different', '--grant', approved.grantId])).exitCode).toBe(1);
    expect(await readFile(f.file, 'utf8')).toBe(before);
  });

  it('requires a new grant for widening and permits narrowing under the signed ceiling', async () => {
    const f = await fixture(); const readOnly = [...add.slice(0, -1), 'read'];
    const review = await f.preview(readOnly);
    const approved = await nativeAdminApproval(f.project, review.action);
    expect((await f.run([...readOnly, '--grant', approved.grantId])).exitCode).toBe(0);
    const before = await readFile(f.file, 'utf8');
    expect((await f.run(add)).exitCode).toBe(1);
    expect(await readFile(f.file, 'utf8')).toBe(before);
    const widening = await f.preview();
    const widenApproval = await nativeAdminApproval(f.project, widening.action);
    expect((await f.run([...add, '--grant', widenApproval.grantId])).exitCode).toBe(0);
    expect((await f.run(readOnly)).exitCode).toBe(0);
    expect((await readAiwgConfig(f.project))?.repos?.[0].allowed).toEqual(['read']);
  });

  it('binds the compatibility copy and leaves both copies untouched without approval', async () => {
    const f = await fixture(); const corpus = join(f.project, 'corpus'); await mkdir(corpus);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', corpus); await writeAiwgConfig(f.project, f.config);
    await installAuthorizationRoot(f.project, f.root, f.ledger.now());
    const copy = join(corpus, 'aiwg.config'); const before = await readFile(f.file, 'utf8');
    const review = await f.preview();
    expect(review.action.resources).toEqual(['.aiwg/aiwg.config', 'corpus/aiwg.config']);
    expect((await f.run(add)).exitCode).toBe(1);
    expect(await readFile(copy, 'utf8')).toBe(before);
    const approved = await nativeAdminApproval(f.project, review.action);
    expect((await f.run([...add, '--grant', approved.grantId])).exitCode).toBe(0);
    expect(await readFile(copy, 'utf8')).toBe(await readFile(f.file, 'utf8'));
  });

  it('rejects a detached CLI process before registration, including --yes', async () => {
    const f = await fixture(false); const before = await readFile(f.file, 'utf8');
    const result = await promisify(execFile)(process.execPath,
      [join(frameworkRoot, 'bin/aiwg.mjs'), 'repo-access', ...add, '--yes'],
      { cwd: f.project, env: process.env, timeout: 60_000 }).then(
      output => ({ ...output, code: 0 }), error => error);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('"inputDigest": "sha256:');
    expect(`${result.stdout}${result.stderr}`).toContain('approval required');
    expect(await readFile(f.file, 'utf8')).toBe(before);
  });

  it('retains distinct workspace and member policy boundaries under a global artifact override', async () => {
    const f = await fixture(); const member = join(f.project, 'member');
    await mkdir(join(member, '.aiwg'), { recursive: true });
    f.config.workspace = { name: 'parent' };
    f.config.repos = [{ name: 'member', path: 'member', allowed: ['read'] }];
    await writeAiwgConfig(f.project, f.config);
    await writeFile(join(member, '.aiwg/aiwg.config'), JSON.stringify({
      ...f.config, repos: undefined, workspace: { member_of: '..' },
    }));
    const layers = await loadHitlLayers(member);
    expect(layers.layers.map(layer => layer.source)).toEqual([f.file, join(member, '.aiwg/aiwg.config')]);
  });

  it.each([['--grant'], ['--authorize'], ['--grant', 'x', '--authorize', 'x']])('rejects malformed approval flags %j', async (...flags) => {
    const f = await fixture(false); const before = await readFile(f.file, 'utf8');
    expect((await f.run([...add, ...flags])).exitCode).toBe(1);
    expect(await readFile(f.file, 'utf8')).toBe(before);
  });

  it('leaves invalid candidate bytes intact before any signed consumption', async () => {
    const f = await fixture(); const review = await f.preview();
    const approved = await nativeAdminApproval(f.project, review.action);
    const raw = JSON.parse(await readFile(f.file, 'utf8'));
    raw.workspace = { member_of: '..' };
    await writeFile(f.file, JSON.stringify(raw));
    const before = await readFile(f.file, 'utf8');
    expect((await f.run([...add, '--grant', approved.grantId])).message).toContain('member back-references');
    expect(await readFile(f.file, 'utf8')).toBe(before);
  });
});
