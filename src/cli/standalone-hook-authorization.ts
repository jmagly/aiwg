// Bind a standalone bridge's planned destinations, preimages, sources and interpreter.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { getPackageRoot } from '../channel/manager.mjs';
import { administrativeTierConfigured } from '../policy/admin-plan.js';
import { deploymentAuthorized } from './deployment-authorization-context.js';
import { contentTreeDigest, deploymentSourceDigest } from './deployment-source-digest.js';
import { authorizeHookInstallation, hooksAuthorized, withAuthorizedHooks } from './hook-installation-plan.js';
import type { HookSource, TranslateOptions, TranslateResult, ProviderTranslator } from '../smiths/hook-bridge/types.js';
import { resolveHermesHomePath } from '../providers/hermes-home.js';

function referencedFiles(value: unknown): Array<{ file: string; digest: string }> {
  if (typeof value === 'string') {
    return fs.existsSync(value) && fs.statSync(value).isFile()
      ? [{ file: path.resolve(value), digest: contentTreeDigest('/', [path.resolve(value)]) }] : [];
  }
  if (value && typeof value === 'object') return Object.values(value).flatMap(referencedFiles);
  return [];
}

export async function runStandaloneHookBatch<T>(project: string, operation: string, inputs: unknown,
  options: TranslateOptions, preview: () => Promise<{ result: T; files: string[] }>, apply: () => Promise<T>): Promise<T> {
  if (deploymentAuthorized() || hooksAuthorized() || !await administrativeTierConfigured(project)) return apply();
  const prepared = await withAuthorizedHooks(preview);
  await authorizeHookInstallation(project, operation, prepared.files.map(file => ({ file, operation: 'merge-hooks' })), options,
    { inputs, options: { scope: options.scope ?? 'project', commandRoot: options.commandRoot ?? options.projectPath,
      hookDirectory: options.hookDirectory ?? null, force: options.force === true },
    referencedFiles: referencedFiles(inputs), interpreter: deploymentSourceDigest(getPackageRoot()) });
  if (options.dryRun) return prepared.result;
  return withAuthorizedHooks(apply);
}

/** Include ownership records and compatibility settings changed by a translator. */
export function standaloneHookDestinations(provider: string, project: string, files: string[]): string[] {
  const directories = [...new Set(files.map(file => path.dirname(file)))];
  const extra = provider === 'factory' || provider === 'factory-prompt-discovery'
    ? ['.factory/settings.json', '.factory/hooks/hooks.json', '.factory/.aiwg-manifest.json'].map(file => path.join(project, file))
    : provider === 'hermes' ? [resolveHermesHomePath('.aiwg-manifest.json')]
      : directories.map(dir => path.join(dir, '.aiwg-manifest.json'));
  return [...new Set([...files, ...extra])];
}

export function withStandaloneHookAuthorization(provider: string, execute: ProviderTranslator, sourceRoot?: string): ProviderTranslator {
  return async (source, options) => {
    const project = options.authorizationProject ?? options.projectPath;
    if (deploymentAuthorized() || hooksAuthorized() || !await administrativeTierConfigured(project)) return execute(source, options);
    const preview = await withAuthorizedHooks(() => execute(source, { ...options, dryRun: true }));
    if (preview.skipped) return preview;
    const files = preview.emittedPaths.map(file => file.replace(/ \(dry-run\)$/, ''));
    const inputFiles = (source.args ?? []).filter(file => fs.existsSync(file) && fs.statSync(file).isFile());
    const inputs = { source, scope: options.scope ?? 'project', commandRoot: options.commandRoot ?? options.projectPath,
      hookDirectory: options.hookDirectory ?? null, force: options.force === true,
      userHome: homedir(), interpreter: deploymentSourceDigest(getPackageRoot()),
      ...(sourceRoot ? { sourceTree: deploymentSourceDigest(sourceRoot) } : {}),
      sources: inputFiles.map(file => ({ file, digest: contentTreeDigest('/', [path.resolve(file)]) })) };
    await authorizeHookInstallation(project, `bridge-${provider}`,
      standaloneHookDestinations(provider, options.projectPath, files).map(file => ({ file,
        operation: files.includes(file) ? 'merge-hooks' as const : 'record-ownership' as const })), options, inputs);
    if (options.dryRun) return preview;
    return withAuthorizedHooks(() => execute(source, options));
  };
}

export function withStandaloneHookInstaller<T extends TranslateOptions & { frameworkRoot: string }>(provider: string,
  execute: (options: T) => Promise<TranslateResult>): (options: T) => Promise<TranslateResult> {
  return options => withStandaloneHookAuthorization(`${provider}-prompt-discovery`, async (_source, next) => execute({ ...options, ...next }), options.frameworkRoot)(
    { id: 'aiwg-prompt-discovery', description: 'Install canonical prompt discovery', command: 'node', events: ['UserPromptSubmit'] } as HookSource, options);
}
