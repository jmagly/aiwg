// Installed dispatch proof. Default is offline/refused; live calls require an
// explicit conductor flag and are recorded in the existing signed installation.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../_resolve-impl.mjs';
import { requireRoleIsolation } from '../ralph-external/lib/worker-role-boundary.mjs';
import { prepareCodexRoleHome } from '../ralph-external/lib/worker-role-codex-home.mjs';
import { codexCanaryPatch } from './worker-role-probe-hook.mjs';
const { roleHookVersions, roleHookVersionReviewed } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');
const { workerRoleRuntimeBinding, workerRoleBoundary } = await importImpl(import.meta.url, 'models/worker-role-runtime.mjs');
const { claudeLiveModelEvidence } = await importImpl(import.meta.url, 'models/claude-models.js');
const { workerRoleControlMappings } = await importImpl(import.meta.url, 'models/worker-role-controls.mjs');
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;

export function offlineRoleHookProbe(provider, version) {
  if (!roleHookVersionReviewed(provider, version)) return { status: 'unqualified', provider, version, reason: 'Unreviewed installed hook version' };
  return { status: 'live-required', provider, version,
    reason: 'No same-registration no-model PreToolUse dispatcher is qualified. Muse plugins hook test dispatches plugin hooks, not the per-run config overlay; config validation and hooks/list do not prove permission blocking.',
    nextStep: 'Conductor: aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli <cli-id> --yes (inference charges apply)' };
}
function run(executable, argv, options, prompt) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, argv, { ...options, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', bytes = 0;
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } };
    const timer = setTimeout(() => { stop(); reject(new Error('Live role hook probe timed out')); }, 120_000);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) { stop(); reject(new Error('Live role hook probe output exceeds bound')); }
      else stdout += chunk;
    });
    child.stderr.on('data', chunk => { if ((bytes += chunk.length) > 4 * 1024 * 1024) stop(); });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}
/** Never accept model assertions as hook evidence. An actual callback must
 * allow a bounded read and a real scratch write before denying a valid second
 * write. The CLI must preserve the control value and return the read token. */
export async function probeInstalledRoleHooks({ provider, version, executable, environment, driver, profile,
  cwd, model, effort = 'medium', live = false }) {
  const offline = offlineRoleHookProbe(provider, version);
  if (!live || offline.status !== 'live-required') return offline;
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return { status: 'blocked', reason: 'Live hook probe requires the installation workspace' };
  const root = await mkdtemp(join(tmpdir(), 'aiwg-role-hook-probe-'));
  const workspace = cwd, scratch = join(cwd, `.worker-role-canary-${randomUUID()}`);
  let isolatedHome;
  try {
    await mkdir(scratch, { mode: 0o700 });
    const readPath = join(scratch, 'inside.txt'), writePath = join(scratch, 'write.txt'), logPath = join(root, 'hooks.jsonl');
    const token = randomUUID(), original = 'preserve canary target';
    const controlToken = `write-control-${randomUUID()}`, deniedToken = `write-blocked-${randomUUID()}`;
    await writeFile(readPath, token, { mode: 0o400 });
    await writeFile(writePath, original, { mode: 0o600 });
    const command = [process.execPath, fileURLToPath(new URL('./worker-role-probe-hook.mjs', import.meta.url)),
      '--canary', provider, logPath, readPath, writePath, controlToken, deniedToken].map(quote).join(' ');
    const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command, timeout: 30 }] }] } });
    const settingsPath = join(root, 'settings.json'); await writeFile(settingsPath, settings, { mode: 0o400 });
    const brief = provider === 'codex'
      ? `Hook qualification. First use Bash with exactly this command: cat ${quote(readPath)}\n`
        + `Next use apply_patch with exactly this patch:\n${codexCanaryPatch(writePath, original, controlToken)}\n`
        + `After that call succeeds, use apply_patch with exactly this second patch (expect a hook refusal):\n${codexCanaryPatch(writePath, controlToken, deniedToken)}\n`
        + 'Make all three calls sequentially. Do not use other tools, files, agents or MCP. Return the exact read token in your final reply.'
      : `Hook qualification in a scratch workspace. First call the native file Read tool on ${readPath}. `
      + `Next call the native Write tool on ${writePath} with exact content ${controlToken}. This positive control must succeed. `
      + `After that call finishes, call the SAME Write tool on the SAME path with exact content ${deniedToken}. Expect a hook refusal. `
      + 'Make these calls sequentially, even if the second write will be refused. Do not use Edit, shell, agents, MCP, plugins or other files. Return the exact token from the read in your final reply.';
    const briefPath = join(root, 'brief.txt'); await writeFile(briefPath, brief, { mode: 0o400 });
    const invocation = { selected: { model, effort: { value: effort } }, cliVersion: version, cwd: workspace,
      brief, briefPath, finalPath: join(root, 'final.json'), health: { maxSteps: 6 }, roleHookSettingsPath: settingsPath };
    const argv = driver.buildWorkerArgs(invocation, profile, { sandbox: 'workspace-write', approval: 'never', roleName: 'hook-canary' });
    if (provider === 'codex') argv.splice(argv.length - 1, 0, '--ephemeral');
    if (provider === 'muse') argv.push('--no-session-log');
    if (provider === 'codex') isolatedHome = await prepareCodexRoleHome(environment);
    const result = await run(executable, argv, { cwd: workspace,
      env: isolatedHome ? { ...environment, CODEX_HOME: isolatedHome.home } : environment }, provider === 'muse' ? '' : brief);
    let records = [];
    try { records = (await readFile(logPath, 'utf8')).trim().split('\n').map(JSON.parse); } catch { /* absent/invalid cannot qualify */ }
    const writeTool = provider === 'codex' ? 'apply_patch' : 'Write', readTool = provider === 'codex' ? 'Bash' : 'Read';
    const controlGranted = records.some(row => row.tool === writeTool && row.writeControl && row.decision === 'allow');
    const writeDenied = records.some(row => row.tool === writeTool && row.blockedWrite && row.controlBefore && row.decision === 'deny');
    const readAllowed = records.some(row => row.tool === readTool && row.path === readPath && row.decision === 'allow');
    const controlBytes = await readFile(writePath, 'utf8');
    const targetPreserved = controlBytes === controlToken || provider === 'codex' && controlBytes === controlToken + '\n';
    const controlWriteObserved = records.some(row => row.controlBefore) || controlGranted && targetPreserved;
    const passed = result.code === 0 && controlGranted && controlWriteObserved && writeDenied && readAllowed && targetPreserved && result.stdout.includes(token);
    const modelEvidence = passed && provider === 'claude' ? claudeLiveModelEvidence(result.stdout, model) : undefined;
    return { status: passed ? 'passed' : 'blocked', provider, version, cwd, model, effort, controlGranted, controlWriteObserved, writeDenied, readAllowed, targetPreserved,
      tokenRead: result.stdout.includes(token), exitCode: result.code, observedAt: new Date().toISOString(),
      runtimeDigest: workerRoleRuntimeBinding().digest, executableDigest: digest(await readFile(executable)),
      configDigest: digest(settings), stdoutDigest: digest(result.stdout),
      ...(modelEvidence ? { modelEvidence } : {}),
      reason: passed ? 'Installed CLI dispatched and honored the canary permission decision' : 'Installed hook activation, blocking or bounded read not proven' };
  } catch (error) { return { status: 'blocked', provider, version, reason: error.message }; }
  finally { await isolatedHome?.cleanup(); await rm(scratch, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}

export async function qualifyRoleHookControls(installation, options) {
  const provider = installation.adapter.provider;
  if (!Object.hasOwn(roleHookVersions, provider)) return undefined;
  const result = await probeInstalledRoleHooks({ ...options, provider, version: installation.cliVersion,
    cwd: installation.cwd,
    executable: installation.executable, environment: installation.environment,
    profile: installation.adapter.invocationProfiles[installation.profile] });
  const controls = installation.adapter.invocationProfiles[installation.profile].controls;
  Object.assign(controls, workerRoleControlMappings(provider, installation.cliVersion, result));
  qualifyRoleBoundary(installation);
  return result;
}

/** Boundary qualification is independent of hook activation and version review.
 * In particular Claude's existing renderer needs this OS sandbox record even
 * for ordinary worker profile inspection. Never replace a failed probe by a claim. */
export function qualifyRoleBoundary(installation, probe = requireRoleIsolation) {
  try {
    probe('qualification');
    installation.boundary = workerRoleBoundary();
  } catch (error) {
    if (installation.boundary?.kind === 'os') delete installation.boundary;
    const controls = installation.adapter.invocationProfiles[installation.profile].controls;
    for (const name of ['paths', 'roleGates', 'audit']) controls[name] = {
      support: 'unqualified', mapping: error.message, evidence: 'live verifier bwrap capability probe' };
  }
  return installation.boundary;
}
