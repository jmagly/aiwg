// Enrolled worker policy changes must use the captured-config publication owner.
import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { testKey } from '../effects/helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { registryKeysCommand } from '../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../src/effects/host-registry/inventory.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { readAiwgConfig } from '../../../src/config/aiwg-config.js';
import { applyWorkerAdoption, proposeWorkerAdoption } from '../../../src/config/worker-adoption.js';
import { writeCapturedPolicyConfig } from '../../../src/config/host-policy-write.js';
import { workerWriteLock } from '../../../src/config/worker-write.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { acceptedPolicyLayers } from '../../../src/effects/host-registry/administrative.js';

let home: string | undefined, restore: (() => void) | undefined;
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); restore?.();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});
it('R2 refuses enrolled worker adoption until the config change receives captured-config authorization', async () => {
  home = fs.mkdtempSync(join(tmpdir(), 'worker-captured-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  const workspace = join(home, 'workspace'), install = join(home, 'install');
  fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(join(install, 'agentic/code/frameworks/sdlc-complete/config'), { recursive: true });
  fs.writeFileSync(join(install, 'agentic/code/frameworks/sdlc-complete/config/models-v2.json'), JSON.stringify({ version: '2.0', defaults: { provider: 'codex', tier: 'standard' }, tiers: {}, providers: {} }));
  const path = join(home, 'key'), key = new LedgerSigningKey(testKey('a'));
  fs.writeFileSync(path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const now = Date.now(), config = { version: '1', effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path } },
    parallelism: { worker_dispatch: true, worker_mode: 'direct', max_parallel_subagents: 1 },
    authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: {
      version: '1', enabled: true, reviewedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000,
      profiles: {}, deny: [], requireReview: [], tiers: { administrative: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600, categories: ['admin.policy.write', 'admin.config.apply', 'admin.delegation.write', 'admin.effect-keys.write'] } },
    } } };
  const file = join(workspace, '.aiwg/aiwg.config'), raw = Buffer.from(JSON.stringify(config));
  fs.writeFileSync(file, raw, { mode: 0o600 });
  const root = signedRoot(authorizationRoot(['administrative']));
  const rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
  fs.writeFileSync(rootPath, root, { mode: 0o600 });
  fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(root, sha256(root)).state), { mode: 0o600 });
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
  const adopted = await registryKeysCommand({ cwd: workspace, args: ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture',
    '--expected-config-digest', byteDigest(raw), '--expected-registry-digest', 'absent', '--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath,
    '--expected-root-sha256', sha256(root), '--expected-root-version', '1', ...['review', 'job', 'delivery'].flatMap(s => ['--subsystem', s, '--dormant']),
    '--subsystem', 'custom', '--id', 'legacy', '--kind', 'file', '--path', path, '--expected-keyid', key.keyid, '--interactive', '--json'] } as any, {}, { confirm: async () => {} });
  expect(adopted!.exitCode, adopted!.message).toBe(0);
  const current = (await readAiwgConfig(workspace))!;
  const proposal = await proposeWorkerAdoption(workspace, { parallelism: { ...current.parallelism, max_parallel_subagents: 2 } }, { aiwgHome: install });
  const approve = async (digest: string, category: string, resources: string[]) => {
    const captured = await prepareAuthorizationGrant(workspace, { tier: 'administrative', categories: [category], verbs: ['write'],
      targets: ['repo:fixture'], environments: ['local'], resources, maxImpact: 'medium', maxUses: 1, actionDigest: digest,
      delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(workspace, captured.grant, 'confirmation', { action: 'accept', content: { confirm: 'confirm' } });
  };
  await approve(proposal.digest, 'admin.config.apply', ['.aiwg/aiwg.config', 'models.json']);
  const before = (await readRegistry()).digest, regenerate = vi.fn(async () => {});
  await expect(applyWorkerAdoption(workspace, proposal, { digest: proposal.digest }, { aiwgHome: install, regenerate })).rejects.toThrow('POLICY_PREVIEW_REQUIRED');
  expect(fs.readFileSync(file)).toEqual(raw); expect((await readRegistry()).digest).toBe(before);
  expect(fs.existsSync(join(workspace, 'models.json'))).toBe(false);
  expect(fs.existsSync(workerWriteLock(workspace))).toBe(false); expect(regenerate).not.toHaveBeenCalled();
  const candidate = JSON.parse(raw.toString()); candidate.parallelism.max_parallel_subagents = 2;
  const preview = (await writeCapturedPolicyConfig(workspace, candidate, { dryRun: true }, 'parallelism.max_parallel_subagents'))!;
  expect(preview.planDigest, JSON.stringify(preview)).toBeTruthy();
  await expect(writeCapturedPolicyConfig(workspace, candidate, { digest: preview.planDigest! }, 'parallelism.max_parallel_subagents')).rejects.toThrow('authorization');
  expect(fs.readFileSync(file)).toEqual(raw); expect((await readRegistry()).digest).toBe(before);
  // A refused attempt needs a fresh frozen plan and a matching consumer approval.
  const fresh = (await writeCapturedPolicyConfig(workspace, candidate, { dryRun: true }, 'parallelism.max_parallel_subagents'))!;
  await approve(fresh.planDigest!, 'admin.policy.write', fresh.review!.plan.affectedProjects[0].resources);
  expect((await writeCapturedPolicyConfig(workspace, candidate, { digest: fresh.planDigest! }, 'parallelism.max_parallel_subagents'))!.exitCode).toBe(0);
  expect((await readAiwgConfig(workspace))!.parallelism!.max_parallel_subagents).toBe(2);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.ceilingPreimages.find(source => source.sourcePath === file)!.digest).toBe(byteDigest(fs.readFileSync(file)));
  await expect(acceptedPolicyLayers(project)).resolves.toHaveLength(1);
}, 30000);
