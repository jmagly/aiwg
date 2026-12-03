import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTemporaryHome } from '../../helpers/temporary-home.mjs';

// Run the CLI and inspect its artifacts without live provider calls.
// The Claude adapter translates and writes three local fixture files.
export function deployModelOverrides(args: string[]) {
  const { home, env, cleanup } = createTemporaryHome('aiwg-model-overrides-');
  const source = path.join(home, 'source');
  const target = path.join(home, 'project');
  const script = path.resolve(import.meta.dirname, '../../../tools/agents/deploy-agents.mjs');
  const tiers = { reasoningModel: 'opus', codingModel: 'sonnet', efficiencyModel: 'haiku' };
  try {
    mkdirSync(path.join(source, 'agents'), { recursive: true });
    mkdirSync(target);
    for (const [name, model] of Object.entries(tiers)) {
      writeFileSync(path.join(source, 'agents', `${name}.md`),
        `---\nname: ${name}\ndescription: A local model override fixture\nmodel: ${model}\ntools: Read\n---\n\n# ${name}\n`);
    }
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script,
      '--source', source, '--target', target, '--provider', 'claude', '--scope', 'project',
      '--copy-all', '--no-context-files', '--no-attribution', '--no-hooks',
      '--skip-commands-migration', '--no-commands-warning', '--deploy-version', 'audit',
      '--quiet', ...args,
    ], {
      cwd: target, env: { ...process.env, ...env, AIWG_RESOLVE_IMPL_FROM: 'src', AIWG_ARTIFACTS_PATH: path.join(home, 'artifacts') },
      encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    });
    const model = (name: string) => {
      const content = readFileSync(path.join(target, '.claude', 'agents', `${name}.md`), 'utf8');
      const value = content.match(/^model:[ \t]*([^\r\n]+)$/m)?.[1];
      if (!value) throw new Error(`Missing deployed model for ${name}: ${content}`);
      return value;
    };
    return {
      reasoningModel: model('reasoningModel'), codingModel: model('codingModel'),
      efficiencyModel: model('efficiencyModel'),
    };
  } finally {
    cleanup();
  }
}
