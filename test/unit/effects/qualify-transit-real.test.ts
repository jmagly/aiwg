// Manual-only qualification/enrollment journey: never runs without an explicit local binary or in CI.
import { expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicRegistrationFixture } from '../../fixtures/effects/public-registration.js';
import { localOpenBao } from '../../fixtures/effects/local-openbao.js';
import { parseTransitArguments, qualifyTransit } from '../../../tools/security/qualify-transit.mjs';
import { TRANSIT_UNSAFE_ENV, type TransitProvider } from '../../../src/effects/transit-signer.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { effectSession, keyProvider } from '../../../src/effects/host.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';

it.skipIf(!process.env.AIWG_TEST_BAO || !!process.env.CI || !!process.env.GITHUB_ACTIONS || !!process.env.GITEA_ACTIONS)(
  'real local OpenBao: public registration, measured qualification, enrollment and signing', async () => {
    vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
    const h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
    let server: Awaited<ReturnType<typeof localOpenBao>> | undefined;
    try {
      for (const key of TRANSIT_UNSAFE_ENV) vi.stubEnv(key, undefined);
      server = await localOpenBao(process.env.AIWG_TEST_BAO!, h.home);
      const caFile = join(h.home, 'ca.pem'), tokenFile = join(h.home, 'token'), evidence = join(h.home, 'evidence');
      writeFileSync(caFile, server.ca, { mode: 0o600 }); writeFileSync(tokenFile, server.token, { mode: 0o600 }); mkdirSync(evidence, { mode: 0o700 });
      expect((await h.register('credential-input', { id: 'bao-token', kind: 'private-file', path: tokenFile })).exitCode).toBe(0);
      const provider: TransitProvider = { id: 'qualified-transit', kind: 'transit', publicSpkiDer: server.publicSpkiDer,
        interaction: 'none', qualification: null, escrowLocations: [], caFile, origin: server.origin, mount: 'transit', key: 'ledger', keyVersion: 1,
        auth: { method: 'token-file', inputRef: 'bao-token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
      const registered = await h.register('provider', provider); expect(registered.exitCode, JSON.stringify(registered.body)).toBe(0);
      const words: string[] = [];
      const result = await qualifyTransit(parseTransitArguments(['--workspace', h.workspace, '--provider-ref', provider.id, '--subsystem', 'job',
        '--evidence-dir', evidence, '--operator', 'isolated integration operator', '--interactive']),
      { interaction: { confirm: async (_display: string, word: string) => { words.push(word); } } });
      // Public evidence only: never server setup replies, root token or signing token.
      console.info(JSON.stringify({ serverVersion: result.report.serverVersion, status: result.status,
        budgetMs: result.report.budgetMs, measuredMaxMs: result.report.measuredMaxMs, observations: result.report.observations, outcomes: result.report.outcomes }, null, 2));
      expect(result.status).toBe('completed');
      expect(result.report.observations.aclStatuses).toEqual([403, 403, 403]);
      expect([400, 500]).toContain(result.report.observations.versionRefusalStatus);
      expect(words.slice(0, 2)).toEqual(['qualify-transit', 'accept-qualification']);
      expect(readFileSync(result.path, 'utf8')).not.toContain(server.token);
      writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
      const enrolled = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'job', '--routine-ref', provider.id,
        '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
      expect(enrolled.exitCode, JSON.stringify(enrolled.body)).toBe(0);
      const initialized = await h.run(['init', '--workspace', h.workspace, '--subsystem', 'job',
        '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
      expect(initialized.exitCode, JSON.stringify(initialized.body)).toBe(0);
      const signer = await keyProvider(await effectSession(h.workspace, 'job')).load();
      try { await signVerifiedBytes(signer, Buffer.from('AIWG real qualification enrollment v1'), signer); }
      finally { await signer.dispose(); }
      console.info('Real qualification: registered, qualified, enrolled, initialized, signed and verified.');
    } finally { await server?.stop(); h.cleanup(); vi.unstubAllEnvs(); }
  }, 60000);
