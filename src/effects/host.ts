/** Shared host configuration for the effect ledger and its signing consumers. */
import { operationSignerProvider } from './key-source-operation.js';
import { basename, resolve } from 'node:path';
import { type SecretStore } from '../auth/credential-store.js';
import { credentialStoreKeyProvider, type LedgerSignerProvider } from './keys.js';
import { bindHostAcceptance } from './host-registry/host-acceptance.js';
import { registeredStore, registeredKeyProvider } from './host-registry/selection.js';
import { assertSigningPlatform } from './host-registry/environment.mjs';
import { EffectLedgerError, usageError as usage } from './errors.js';
import { openEffectLedger, type EffectLedger } from './ledger.js';
import type { CheckpointSink } from './checkpoint-sinks.js';
import type { EffectScope, EffectSubsystem } from './types.js';
import type { EffectVerifier, EffectVerifierRegistry } from './verifiers/index.js';
import type { TrackerVerifierOptions } from './verifiers/tracker.js';

export interface EffectKeyProviderConfig {
  /** `credential-store` (default): the host secret service. `file`: an explicit mode-0600 file fallback. */
  type?: 'credential-store' | 'file' | 'registered';
  ref?: string;
  service?: string;
  /** Defaults to `ledger/<tenant>/<project>/<subsystem>`. */
  account?: string;
  /** Required for `file`. */
  path?: string;
}

export interface EffectHostConfig {
  tenant?: string;
  project?: string;
  writer?: string;
  keyProvider?: EffectKeyProviderConfig;
}

/** Test and embedding seams. Production uses host configuration only. */
export interface EffectCliDeps {
  approvalTestHost?: import('./detached-human-approval.js').ApprovalTestHost;
  /** Replace the configured key store. `role` is `current` or `next` (the staged successor during rotation). */
  keyStore?: (role: 'current' | 'next', account: string) => SecretStore;
  sink?: CheckpointSink;
  clock?: () => number;
  env?: NodeJS.ProcessEnv;
  /**
   * Extra verifiers registered after the built-ins. An extension whose kind is
   * a tracker kind replaces the configured tracker verifier of that kind.
   */
  verifiers?: EffectVerifier[];
  /** Overrides for the tracker verifiers (transport, clock, config and remotes). */
  tracker?: Partial<TrackerVerifierOptions>;
  lockTimeoutMs?: number;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/;

function defaultProject(projectDir: string): string {
  const cleaned = basename(resolve(projectDir)).replace(/[^A-Za-z0-9._:/@-]/g, '-').replace(/^[^A-Za-z0-9]+/, '');
  return cleaned && IDENTIFIER.test(cleaned) ? cleaned : 'project';
}

async function hostConfig(projectDir: string): Promise<EffectHostConfig> {
  let config: unknown;
  try { config = await (await import('../config/aiwg-config.js')).readAiwgConfig(projectDir); }
  catch { throw new EffectLedgerError('usage', 'aiwg.config could not be read', 'config-unreadable'); }
  const effects = (config as { effects?: unknown } | null)?.effects;
  if (effects === undefined || effects === null) return {};
  if (typeof effects !== 'object' || Array.isArray(effects)) throw usage('aiwg.config effects must be an object', 'config-invalid');
  return effects as EffectHostConfig;
}

export interface Session {
  projectDir: string;
  scope: EffectScope;
  config: EffectHostConfig;
  account: string;
  deps: EffectCliDeps;
  env: NodeJS.ProcessEnv;
}

export function keyStore(session: Session, role: 'current' | 'next'): SecretStore | null {
  assertSigningPlatform();
  if (session.deps.keyStore) return session.deps.keyStore(role, session.account);
  return registeredStore(session, role);
}

export function keyProvider(session: Session): LedgerSignerProvider {
  if (session.deps.keyStore) return { name: 'injected', async preflight() { assertSigningPlatform(); }, async load(options = {}) {
    assertSigningPlatform();
    return credentialStoreKeyProvider({ account: session.account, store: session.deps.keyStore!('current', session.account), subsystem: session.scope.subsystem }).load(options);
  } };
  return operationSignerProvider(registeredKeyProvider(session), `${session.projectDir}/${session.scope.subsystem}`);
}

export function signerProvider(session: Session): LedgerSignerProvider { return keyProvider(session); }

export function describeKeyProvider(session: Session): Record<string, string> {
  if (session.deps.keyStore) {
    const provider = session.config.keyProvider;
    if (provider?.type === 'file') return { type: 'file', account: session.account };
    if (provider?.type === 'credential-store') return { type: 'credential-store', service: provider.service ?? 'effects.aiwg.io', account: session.account };
    return { type: 'injected', account: session.account };
  }
  return { type: 'registered', subsystem: session.scope.subsystem };
}

export function openLedger(session: Session, registry?: EffectVerifierRegistry): EffectLedger {
  const writer = session.config.writer ?? 'cli';
  return bindHostAcceptance(openEffectLedger({
    projectDir: session.projectDir, scope: session.scope, writer, signerProvider: signerProvider(session),
    ...(session.deps.clock ? { clock: session.deps.clock } : {}),
    ...(session.deps.sink ? { sink: session.deps.sink } : {}),
    ...(registry ? { verifiers: registry } : {}),
    ...(session.deps.lockTimeoutMs ? { lockTimeoutMs: session.deps.lockTimeoutMs } : {}),
  }), !session.deps.keyStore);
}

/** Resolve the same host scope and key provider for CLI and qualification evidence. */
export async function effectSession(projectDir: string, subsystem: EffectSubsystem = 'delivery', deps: EffectCliDeps = {}): Promise<Session> {
  const config = await hostConfig(projectDir);
  const tenant = config.tenant ?? 'local';
  const project = config.project ?? defaultProject(projectDir);
  if (!IDENTIFIER.test(tenant) || !IDENTIFIER.test(project)) throw usage('aiwg.config effects tenant and project must be identifiers', 'config-invalid');
  const scope: EffectScope = { tenant, project, subsystem };
  const env = deps.env ?? process.env;
  const account = config.keyProvider?.account ?? `ledger/${tenant}/${project}/${subsystem}`;
  return { projectDir, scope, config, account, deps, env };
}
