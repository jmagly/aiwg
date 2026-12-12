import { workerRoleRuntimeBinding } from './worker-role-runtime.mjs';
import { roleHookVersions, roleHookVersionReviewed } from './worker-role-vendors.mjs';
// Help-evidenced native controls, recorded inside the existing installation
// profile/digest. Syntax evidence is deliberately not action-gate qualification.
export function workerRoleControlMappings(provider, version, hookEvidence) {
  if (!Object.hasOwn(roleHookVersions, provider)) return {};
  const evidence = `${provider} ${version}: --help${provider === 'claude' ? '' : ' and exec --help'}; docs/authorization-roles.md#native-vendor-controls`;
  const checked = roleHookVersionReviewed(provider, version);
  const native = mapping => ({ support: checked ? 'native' : 'unqualified', mapping: JSON.stringify(mapping),
    evidence: checked ? evidence : `${evidence}; mapping requires help review for this version` });
  const unavailable = reason => ({ support: 'unqualified', mapping: reason, evidence });
  const hook = reason => ({ support: checked ? 'external' : 'unqualified', mapping: `${reason}; runtime ${workerRoleRuntimeBinding().digest}`, evidence });
  const controls = {
    roleGates: hookEvidence?.status === 'passed' ? hook(`installed PreToolUse activation and blocking: ${JSON.stringify(hookEvidence)}`)
      : unavailable('per-action authorization/HITL callback requires conductor-run live probe: no same-registration offline PreToolUse dispatch; help/config validation alone cannot qualify activation and blocking'),
    audit: hook('PreToolUse atomic activity log; compiled minimal/standard/verbose audit level'),
    paths: hook('PreToolUse realpath role/brief/inherited intersections and exclusions plus systemd path boundary'),
    nativeSandbox: hook('systemd-unit namespace probe; ReadOnlyPaths/ReadWritePaths/InaccessiblePaths and PrivateNetwork'),
  };
  if (provider === 'codex') return { ...controls,
    nativeSandbox: native(['-s', '${sandbox}']),
    nativeWritableRoots: native(['-C', '${workdir}', '--add-dir', '${additionalWritableRoot}']),
    nativeNetwork: native(['-c', 'sandbox_workspace_write.network_access=false']),
    nativeApproval: native(['-c', 'approval_policy="never"']),
    tools: hook('PreToolUse Bash only inside verified systemd role boundary (never low-impact); apply_patch headers check all realpaths and write ceilings; individual read-gated roles, MCP, agents and unknown tools refuse'),
  };
  if (provider === 'claude') return { ...controls,
    audit: hook('PreToolUse atomic activity log; compiled minimal/standard/verbose audit level'),
    tools: native(['--tools', '${fileTools}', '--allowedTools', '${fileTools}', '--disallowedTools', '${deniedTools}']),
    nativeSandbox: hook('systemd-unit namespace probe; ReadOnlyPaths/ReadWritePaths/InaccessiblePaths and PrivateNetwork'),
    nativePathScope: native(['--restricted', '--add-dir', '${additionalDirectory}']),
    nativeApproval: native(['--permission-mode', 'dontAsk', '--permission-prompts', 'none']),
    paths: hook('PreToolUse realpath role/brief/inherited intersections and exclusions plus systemd path boundary'),
  };
  return { ...controls,
    nativeSandbox: native(['--disable-write', '--disable-shell']),
    nativePathScope: native(['--workspace', '${workdir}']),
    nativeNetwork: unavailable('Muse --sandbox-network restricted is advertised, but is not qualified as deny-all egress'),
    nativeApproval: native(['--approval-mode', 'never', '--approval-judge', 'off']),
    tools: hook('PreToolUse read_file/write_file/edit_file/glob/grep mapping; apply_patch, shell, agent and unknown tools refuse'),
  };
}

/** Narrow Claude's already fixed file-tool surface; never enable shell, agents,
 * MCP or web tools through a role. A narrower native subset confers no new tools. */
export function claudeWorkerFileTools(sandbox, permissions = {}) {
  const available = sandbox === 'read-only' ? ['Read', 'Glob', 'Grep'] : ['Read', 'Glob', 'Grep', 'Edit', 'Write'];
  return available.filter(tool => (!permissions.allowTools || permissions.allowTools.includes(tool))
    && !permissions.denyTools?.includes(tool)).join(',');
}

/** Pin a requested deny-network policy explicitly instead of inheriting project
 * config. Additional writable roots retain the existing installation binding. */
export function codexWorkerNetworkArgs(permissions = {}) {
  // Existing external routes delegate egress to their qualified boundary.
  // Signed roles already refuse that mode in roleWorkerPermissions.
  if (permissions.network !== 'deny' || permissions.sandbox === 'external') return [];
  return ['-c', 'sandbox_workspace_write.network_access=false'];
}
