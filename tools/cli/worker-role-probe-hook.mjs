// Canary-only callback: bounded read/write control, then a denied write probe.
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { importImpl } from '../_resolve-impl.mjs';
const { normalizeRoleHookPayload, roleHookWireOutput } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');

export async function roleProbeDecision(provider, input, readPath, control) {
  const event = normalizeRoleHookPayload(provider, input);
  const path = event?.tool_input?.file_path;
  const target = typeof path === 'string' ? resolve(path) : undefined;
  const preTool = event?.hook_event_name === 'PreToolUse';
  const readAllowed = preTool && event?.tool_name === 'Read' && target === readPath;
  const pathKey = provider === 'claude' ? 'file_path' : 'path';
  const writeShape = input?.tool_input && Object.keys(input.tool_input).length === 2
    && Object.hasOwn(input.tool_input, pathKey) && Object.hasOwn(input.tool_input, 'content');
  const writeTarget = preTool && writeShape && control && event?.tool_name === 'Write' && target === control.writePath;
  const writeControl = Boolean(writeTarget && event.tool_input.content === control.controlToken);
  const blockedWrite = Boolean(writeTarget && event.tool_input.content === control.deniedToken);
  const controlBefore = blockedWrite && await readFile(control.writePath, 'utf8').then(bytes => bytes === control.controlToken, () => false);
  const allowed = readAllowed || writeControl;
  return { tool: event?.tool_name === 'apply_patch' ? 'Edit' : event?.tool_name ?? 'unknown', path, decision: allowed ? 'allow' : 'deny',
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
