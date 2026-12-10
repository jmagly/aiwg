// Compiles already human-approved role assignments; the CLI never creates grants.
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { authorizationReadLedger } from '../../policy/authorization-operations.js';
import { compileAccessRole } from '../../roles/compile.js';
import { compileRoleBundle, readRoleBundle, type RoleAssignment } from '../../roles/bundle.js';
import type { CommandHandler } from './types.js';
const help = 'aiwg roles compile <role.yaml> --agent <id> --repo <slug> --environment <name> --grant-id <id> --output <bundle.json>\n'
  + 'aiwg roles compile <role.yaml> --preview\n'
  + 'aiwg roles verify --bundle <bundle.json> --agent <id> --repo <slug> --environment <name>\n'
  + 'Grant creation requires aiwg_role_grant_request native MCP confirmation.';
export const rolesHandler: CommandHandler = {
  id: 'roles', name: 'Access roles', description: 'Compile and verify signed OpsRole/WorkflowRole assignments', category: 'utility', aliases: ['roles'],
  async help() { return { exitCode: 0, message: help }; },
  async execute(ctx) {
    try {
      const [operation, ...args] = ctx.args;
      if (!['compile', 'verify'].includes(operation)) throw new Error(help);
      let roleFile: string | undefined;
      if (operation === 'compile') roleFile = args.shift();
      const flags: Record<string, string> = {};
      for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (!['--agent', '--repo', '--environment', '--grant-id', '--output', '--bundle', '--preview'].includes(flag) || flag in flags) throw new Error('Invalid or duplicate roles flag');
        if (flag === '--preview') { flags[flag] = 'true'; continue; }
        const value = args[++i];
        if (!value || value.startsWith('--') || value.includes('\0')) throw new Error(`${flag} requires a value`);
        flags[flag] = value;
      }
      if (operation === 'compile' && (!roleFile || roleFile.startsWith('--'))) throw new Error('compile requires a role YAML path');
      if (flags['--preview']) {
        if (operation !== 'compile' || Object.keys(flags).length !== 1) throw new Error('--preview cannot create or verify a bundle');
        console.log(JSON.stringify(compileAccessRole(await readFile(roleFile!, 'utf8')), null, 2));
        return { exitCode: 0 };
      }
      for (const flag of ['--agent', '--repo', '--environment', ...(operation === 'compile' ? ['--grant-id', '--output'] : ['--bundle'])]) {
        if (!flags[flag]) throw new Error(`Missing required ${flag}`);
      }
      if (operation === 'compile' && flags['--bundle'] || operation === 'verify' && (flags['--grant-id'] || flags['--output'])) throw new Error('Invalid flags for roles operation');
      const assignment = { agent: flags['--agent'], repo: flags['--repo'], environment: flags['--environment'] } as RoleAssignment;
      const ledger = await authorizationReadLedger(ctx.cwd);
      if (operation === 'compile') {
        if (!isAbsolute(flags['--output'])) throw new Error('--output requires an absolute path');
        const bundle = await compileRoleBundle(ledger, await readFile(roleFile!, 'utf8'), assignment, flags['--grant-id']);
        await writeFile(flags['--output'], JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        console.log(JSON.stringify({ status: 'compiled', role: compileAccessRole(bundle.roleYaml).name, output: flags['--output'] }));
      } else console.log(JSON.stringify({ status: 'verified', role: await readRoleBundle(ledger, flags['--bundle'], assignment) }));
      return { exitCode: 0 };
    } catch (error) { return { exitCode: 2, message: error instanceof Error ? error.message : 'Role compilation failed' }; }
  },
};
