// Canary-only callback: bounded read/write control, then a denied write probe.
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { importImpl } from '../_resolve-impl.mjs';
const { normalizeRoleHookPayload, roleHookWireOutput } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');
const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;

export function codexCanaryPatch(path, before, after) {
  return `*** Begin Patch\n*** Update File: ${path}\n@@\n-${before}\n+${after}\n*** End Patch`;
}

export async function roleProbeDecision(provider, input, readPath, control) {
  const event = normalizeRoleHookPayload(provider, input);
  const path = event?.tool_input?.file_path;
  const target = typeof path === 'string' ? resolve(path) : undefined;
  const preTool = event?.hook_event_name === 'PreToolUse';
  let readAllowed = preTool && event?.tool_name === 'Read' && target === readPath;
  const pathKey = provider === 'claude' ? 'file_path' : 'path';
  const writeShape = input?.tool_input && Object.keys(input.tool_input).length === 2
    && Object.hasOwn(input.tool_input, pathKey) && Object.hasOwn(input.tool_input, 'content');
  const writeTarget = preTool && writeShape && control && event?.tool_name === 'Write' && target === control.writePath;
  let writeControl = Boolean(writeTarget && event.tool_input.content === control.controlToken);
  let blockedWrite = Boolean(writeTarget && event.tool_input.content === control.deniedToken);
  let observedPath = path;
  if (provider === 'codex') {
    const input = event?.tool_input;
    readAllowed = preTool && event.tool_name === 'Bash' && input?.command === `cat ${quote(readPath)}`;
    observedPath = readAllowed ? readPath : undefined;
    // Codex sends the patch text as tool_input.command, like Bash.
    const patch = typeof input?.command === 'string' ? input.command.trimEnd() : undefined;
    try {
      const { parseRolePatch } = await importImpl(import.meta.url, 'roles/patch.js');
      const paths = parseRolePatch(patch);
      const bounded = preTool && event.tool_name === 'apply_patch' && Object.keys(input).length === 1
        && paths.length === 1 && paths[0] === control.writePath;
      writeControl = bounded && patch === codexCanaryPatch(control.writePath, 'preserve canary target', control.controlToken);
      blockedWrite = bounded && patch === codexCanaryPatch(control.writePath, control.controlToken, control.deniedToken);
      if (bounded) observedPath = control.writePath;
    } catch { writeControl = false; blockedWrite = false; }
  }
  const controlBefore = blockedWrite && await readFile(control.writePath, 'utf8').then(bytes => bytes === control.controlToken
    || provider === 'codex' && bytes === control.controlToken + '\n', () => false);
  const allowed = readAllowed || writeControl;
  return { tool: event?.tool_name ?? 'unknown', path: observedPath, decision: allowed ? 'allow' : 'deny',
    writeControl, blockedWrite, controlBefore,
    reason: allowed ? 'Role hook canary: bounded positive control' : 'Role hook canary: tool refused' };
}
if (process.argv[2] === '--canary') {
  const [provider, logPath, readPath, writePath, controlToken, deniedToken] = process.argv.slice(3);
  try {
    const chunks = []; let count = 0;
    for await (const chunk of process.stdin) {
      if ((count += chunk.length) > 262144) throw new Error('Canary input exceeds bound');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks).toString('utf8');
    const result = await roleProbeDecision(provider, JSON.parse(bytes), readPath, { writePath, controlToken, deniedToken });
    await appendFile(logPath, JSON.stringify(result) + '\n', { mode: 0o600 });
    process.stdout.write(JSON.stringify(roleHookWireOutput(provider, result)) + '\n');
  } catch { process.stderr.write('Role hook canary: callback failed\n'); process.exitCode = 2; }
}
