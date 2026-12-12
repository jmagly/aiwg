// Vendor wire adapters only; action authority stays in roles/tool-hook.
import { readFileSync } from 'node:fs';

// Reviewed installed versions. Additions need a help diff against a reviewed
// version showing the mapped flags unchanged; the live canary still decides.
export const roleHookVersions = { claude: ['2.1.337', '2.1.346'], codex: ['0.163.0', '0.172.0'], muse: ['1.4.28'] };
export const roleHookVersionReviewed = (provider, version) =>
  Object.hasOwn(roleHookVersions, provider) && roleHookVersions[provider].includes(version);
const toml = value => {
  if (Array.isArray(value)) return `[${value.map(toml).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, item]) => `${key}=${toml(item)}`).join(',')}}`;
  return JSON.stringify(value);
};
export function roleHookConfigArgs(provider, settings) {
  const hooks = JSON.parse(settings).hooks;
  if (provider === 'codex') return ['--dangerously-bypass-hook-trust', '-c', `hooks.PreToolUse=${toml(hooks.PreToolUse)}`];
  if (provider === 'muse') return ['-c', `hooks=${JSON.stringify(hooks)}`];
  throw new Error('Unsupported inline role hook provider');
}
export function workerRoleHookArgs(provider, invocation, permissions) {
  if (!permissions?.roleName) return [];
  const file = invocation.roleHookSettingsPath;
  if (typeof file !== 'string' || !file.startsWith('/')) throw new Error(`Role '${permissions.roleName}': per-launch hook settings required`);
  return roleHookConfigArgs(provider, readFileSync(file, 'utf8'));
}
/** Extract the content-addressed file from its bound command, never from model data. */
export function inlineRoleHookCommand(args, provider) {
  const prefix = provider === 'codex' ? 'hooks.PreToolUse=' : 'hooks=';
  const entries = args.filter((arg, index) => args[index - 1] === '-c' && arg.startsWith(prefix));
  if (entries.length !== 1) throw new Error('Exactly one per-launch role hook configuration required');
  // The context suffix is common to both TOML and JSON encoded commands.
  const matches = [...entries[0].matchAll(/'([A-Za-z0-9+/=]+)' '(sha256:[a-f0-9]{64})'/g)];
  if (matches.length !== 1) throw new Error('Invalid inline role hook command');
  return { encoded: matches[0][1], digest: matches[0][2] };
}
export function stripWorkerRoleHookArgs(args, provider) {
  const { encoded, digest } = inlineRoleHookCommand(args, provider);
  const context = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  if (context.provider !== provider) throw new Error('Role hook provider mismatch');
  const prefix = provider === 'codex' ? 'hooks.PreToolUse=' : 'hooks=';
  const index = args.findIndex((arg, i) => args[i - 1] === '-c' && arg.startsWith(prefix));
  const remaining = [...args]; remaining.splice(index - 1, 2);
  if (provider === 'codex') {
    if (remaining.filter(arg => arg === '--dangerously-bypass-hook-trust').length !== 1) throw new Error('Vetted role hook trust required');
    remaining.splice(remaining.indexOf('--dangerously-bypass-hook-trust'), 1);
  }
  return { args: remaining, encoded, digest };
}
/** Wire normalization grants nothing. Codex shell/patch authorization requires
 * the verified OS boundary in the host hook. MCP and unknown tools refuse. */
export function normalizeRoleHookPayload(provider, payload) {
  if (provider === 'claude') return payload;
  if (!payload || payload.hook_event_name !== 'PreToolUse' || !payload.tool_input
    || typeof payload.tool_input !== 'object' || Array.isArray(payload.tool_input)) return null;
  const names = provider === 'muse'
    ? { read_file: 'Read', write_file: 'Write', edit_file: 'Edit', glob: 'Glob', grep: 'Grep', apply_patch: 'Edit' }
    : provider === 'codex' ? { read_file: 'Read', write_file: 'Write', apply_patch: 'Edit' } : {};
  if (provider === 'codex' && ['Bash', 'apply_patch'].includes(payload.tool_name)) return payload;
  const tool = Object.hasOwn(names, payload.tool_name) ? names[payload.tool_name] : undefined;
  if (!tool) return null;
  // apply_patch is never authorized by a generic file-path projection: it can
  // touch multiple files and rename targets. Keep it denied until fully mapped.
  if (payload.tool_name === 'apply_patch') return { ...payload, tool_name: 'apply_patch', tool_input: {} };
  const input = payload.tool_input;
  return { ...payload, tool_name: tool, tool_input: { ...input,
    ...(['Read', 'Write', 'Edit'].includes(tool) ? { file_path: input.path } : {}) } };
}
export function roleHookWireOutput(provider, decision) {
  // These CLIs reject bare allow. Empty output continues through native policy;
  // it neither authorizes a tool nor supplies an updated model input.
  if (provider !== 'claude' && decision.decision === 'allow') return {};
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision.decision,
    permissionDecisionReason: decision.reason } };
}
