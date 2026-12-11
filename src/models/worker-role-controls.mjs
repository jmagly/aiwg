import { workerRoleRuntimeBinding } from './worker-role-runtime.mjs';
// Help-evidenced native controls, recorded inside the existing installation
// profile/digest. Syntax evidence is deliberately not action-gate qualification.
const evidenceVersions = { codex: '0.163.0', claude: '2.1.337', muse: '1.4.28' };
export function workerRoleControlMappings(provider, version) {
  if (!Object.hasOwn(evidenceVersions, provider)) return {};
  const evidence = `${provider} ${version}: --help${provider === 'claude' ? '' : ' and exec --help'}; docs/authorization-roles.md#native-vendor-controls`;
  const checked = version === evidenceVersions[provider];
  const native = mapping => ({ support: checked ? 'native' : 'unqualified', mapping: JSON.stringify(mapping),
    evidence: checked ? evidence : `${evidence}; mapping requires help review for this version` });
  const unavailable = reason => ({ support: 'unqualified', mapping: reason, evidence });
  const hook = reason => ({ support: checked ? 'external' : 'unqualified', mapping: `${reason}; runtime ${workerRoleRuntimeBinding().digest}`, evidence });
  const controls = {
    roleGates: unavailable('per-action authorization/HITL callback is unqualified: installed event types alone do not establish blocking, trust and per-launch registration semantics'),
    audit: unavailable('native CLI transcript does not enforce the compiled role audit level'),
  };
  if (provider === 'codex') return { ...controls,
    nativeSandbox: native(['-s', '${sandbox}']),
    nativeWritableRoots: native(['-C', '${workdir}', '--add-dir', '${additionalWritableRoot}']),
    nativeNetwork: native(['-c', 'sandbox_workspace_write.network_access=false']),
    nativeApproval: native(['-c', 'approval_policy="never"']),
    tools: unavailable('Codex exposes no qualified tool allow/deny filter; a read-only shell sandbox does not deny Bash'),
    paths: unavailable('Codex writable roots do not enforce conjunctive role/brief read-path globs, exclusions and symlink ceilings'),
  };
  if (provider === 'claude') return { ...controls,
    roleGates: hook('PreToolUse per-action authorization/HITL callback; src/roles/tool-hook.ts; administrative actions refused'),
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
    tools: unavailable('Muse --disable-write/--disable-shell are coarse controls, not a qualified arbitrary tool allow/deny filter; --permission-profile requires separately verified profile semantics'),
    paths: unavailable('Muse --workspace does not qualify conjunctive role/brief globs, forbidden paths and symlink ceilings; --trust-workspace grants no path restriction'),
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
