// Parse the worktree preparation flags before legacy Ralph loop initialization.
import { prepareDispatchTree, removeDispatchTree } from './worker-tree-dispatch.mjs';

export async function runWorkerTreeCli(args, print = console.log) {
  try {
    const values = new Map();
    const allowed = new Set(['--prepare-worker-tree', '--remove-worker-tree', '--branch', '--base', '--from', '--repo']);
    for (let index = 0; index < args.length; index += 2) {
      const flag = args[index];
      if (!allowed.has(flag) || values.has(flag)) throw new Error(`unknown or duplicate argument: ${flag}`);
      const value = args[index + 1];
      if (!value || value.startsWith('-')) throw new Error(`missing value for ${flag}`);
      values.set(flag, value);
    }
    const prepare = values.has('--prepare-worker-tree');
    if (prepare === values.has('--remove-worker-tree')) throw new Error('select exactly one worker tree operation');
    if (prepare && (!values.has('--branch') || !values.has('--base'))) throw new Error('prepare requires --branch and --base');
    if (!prepare && (values.has('--branch') || values.has('--base'))) throw new Error('remove does not accept --branch or --base');
    const result = await (prepare ? prepareDispatchTree : removeDispatchTree)({
      target: values.get(prepare ? '--prepare-worker-tree' : '--remove-worker-tree'),
      branch: values.get('--branch'), base: values.get('--base'), from: values.get('--from'), repo: values.get('--repo'),
    });
    const source = prepare ? ` repo ${JSON.stringify(result.repo)} base ${result.base}` : '';
    print(`${prepare ? 'ready' : 'removed'} ${JSON.stringify(result.tree)}${source}${result.unchanged ? ' unchanged' : ''}`);
    return 0;
  } catch (error) {
    print(`blocked ${String(error.message).replace(/[\r\n]+/g, ' ')}`);
    return 1;
  }
}
