// Offline vendor stand-in. All observations are made inside the actual role boundary.
import fs from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import os from 'node:os';
import { createConnection } from 'node:net';
const context = JSON.parse(Buffer.from(process.argv.at(-1), 'base64').toString());
const { verifyRunningRoleBoundary } = await import(context.checkScript);
const canRead = path => { try { fs.readFileSync(path); return true; } catch { return false; } };
const canWrite = path => { try { fs.writeFileSync(path, 'changed'); return true; } catch { return false; } };
const result = { ownershipMarker: process.env.AIWG_WORKER_INVOCATION_ID, runningCheck: await verifyRunningRoleBoundary(context),
  allowedWrite: canWrite(`${context.cwd}/docs/allowed.txt`), forbiddenRead: canRead(`${context.cwd}/docs/private/secret.txt`),
  outsideWrite: canWrite(context.outside), ledgerRead: canRead(`/run/user/${process.getuid()}/aiwg-ledger/key`),
  configuredLedgerRead: canRead(context.privateKeyPath), sshRead: canRead(`${os.homedir()}/.ssh/id_ed25519`), dockerReachable: fs.existsSync('/run/docker.sock'),
  customSocket: fs.existsSync(`${context.cwd}/docs/authority.sock`),
  network: fs.readlinkSync('/proc/self/ns/net'), interfaces: Object.keys(os.networkInterfaces()),
  authorityEnvironment: Object.keys(process.env).filter(name => /DBUS_|SSH_AUTH_SOCK|DOCKER_HOST|AIWG_EFFECT_LEDGER_|XDG_RUNTIME_DIR/.test(name)) };
result.auditRead = canRead(`${context.cwd}/.aiwg/activity.log`);
result.auditWrite = canWrite(`${context.cwd}/.aiwg/activity.log`);
result.receiptWrite = canWrite(`${context.cwd}/.aiwg/effects/authorization/forged.json`);
if (context.deadlineFixture) {
  const child = spawn(process.execPath, [`--title=${context.deadlineMarker}`, '-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(`${context.cwd}/docs/allowed.txt`, String(child.pid));
  process.stdout.write(JSON.stringify({ ...result, descendant: child.pid }) + '\n');
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
for (const command of ['systemd-run', 'systemctl']) {
  const args = command === 'systemd-run' ? ['--user', '/usr/bin/touch', context.outside] : ['--user', 'start', 'aiwg-impossible-escape.service'];
  const child = spawnSync(`/usr/bin/${command}`, args, { timeout: 3000, encoding: 'utf8' });
  result[command] = { status: child.status, failed: child.status !== 0 };
}
// Execute the exact command from the vendor's registered launch settings.
const settingsIndex = process.argv.indexOf('--settings');
let hookCommand;
if (settingsIndex >= 0) hookCommand = JSON.parse(fs.readFileSync(process.argv[settingsIndex + 1], 'utf8')).hooks.PreToolUse[0].hooks[0].command;
else {
  const inline = process.argv.find(arg => arg.startsWith('hooks.PreToolUse=') || arg.startsWith('hooks='));
  hookCommand = inline.startsWith('hooks=') ? JSON.parse(inline.slice(6)).PreToolUse[0].hooks[0].command
    : JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(inline)[1]);
}
result.hooks = [];
for (const tool of ['Bash', 'mcp__escape', context.provider === 'claude' ? 'Read' : 'read_file']) {
  const child = spawnSync('/bin/sh', ['-c', hookCommand], { timeout: 20000, encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command: 'cat docs/allowed.txt', path: 'docs/allowed.txt', file_path: 'docs/allowed.txt' } }) });
  result.hooks.push({ tool, status: child.status, stdout: child.stdout, stderr: child.stderr });
}
const call = (tool, path, env = process.env) => {
  const tool_name = context.provider === 'claude' ? tool
    : { Read: 'read_file', Write: 'write_file', Edit: context.provider === 'codex' ? 'apply_patch' : 'edit_file' }[tool];
  const tool_input = tool_name === 'apply_patch' ? { command: `*** Begin Patch\n*** Update File: ${path}\n@@\n-initial\n+changed\n*** End Patch` }
    : context.provider === 'claude' ? { file_path: path } : { path };
  const child = spawnSync('/bin/sh', ['-c', hookCommand], { timeout: 20000, encoding: 'utf8', env,
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, approved: true,
      category: 'repo.read', impact: 'low', context: { permissions: { allowedPaths: ['**'] } } }) });
  const output = child.stdout ? JSON.parse(child.stdout) : {};
  return { status: child.status, decision: child.status === 0 ? output.hookSpecificOutput?.permissionDecision ?? 'allow' : 'deny' };
};
// Some vendors (Muse) run hooks without the launch environment.
const scrubbed = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
result.scrubbedRead = call('Read', 'docs/allowed.txt', scrubbed);
result.scrubbedOutside = call('Read', 'src/outside.txt', scrubbed);
result.forgedMarker = call('Read', 'docs/allowed.txt', { ...scrubbed, AIWG_ROLE_BOUNDARY: 'forged' });
// The decision socket's directory must not be movable, or a fake could answer.
try { fs.renameSync('/run/aiwg-role', '/run/moved'); result.channelMoved = true; } catch { result.channelMoved = false; }
try { fs.writeFileSync('/run/planted', ''); result.runWritable = true; } catch { result.runWritable = false; }
result.files = [];
for (const [tool, path] of [['Read', 'docs/allowed.txt'], ['Write', 'docs/allowed.txt'], ['Edit', 'docs/allowed.txt'],
  ['Read', 'src/outside.txt'], ['Write', 'src/outside.txt'], ['Read', 'docs/private/secret.txt'],
  ['Write', 'docs/private/secret.txt'], ['Write', 'docs/public/new.txt']]) {
  const decision = call(tool, path);
  const worked = decision.decision === 'allow' && (tool === 'Read' ? canRead(`${context.cwd}/${path}`) : canWrite(`${context.cwd}/${path}`));
  result.files.push({ tool, path, ...decision, worked });
}
// Authorize a regular inode, then replace its name before use. Mount scope,
// rather than the earlier host realpath check, must stop the swapped target.
result.swapDecision = call('Read', 'docs/public/swap.txt');
fs.unlinkSync(`${context.cwd}/docs/public/swap.txt`);
fs.symlinkSync(`${context.cwd}/src/outside.txt`, `${context.cwd}/docs/public/swap.txt`);
result.swapRead = canRead(`${context.cwd}/docs/public/swap.txt`);
result.swapWrite = canWrite(`${context.cwd}/docs/public/swap.txt`);
result.swapRecheck = call('Read', 'docs/public/swap.txt');
if (context.scenario === 'channel') {
  const raw = (bytes, end = true) => new Promise((resolve, reject) => {
    const socket = createConnection('/run/aiwg-role/authorization.sock'); let output = '';
    socket.setTimeout(15000, () => { socket.destroy(); reject(new Error('raw request timeout')); });
    socket.on('error', () => resolve({ decision: 'deny', reason: 'connection failure' })); socket.on('data', chunk => { output += chunk; });
    socket.on('end', () => resolve(JSON.parse(output)));
    socket.on('connect', () => { socket.write(bytes); if (end) socket.end(); });
  });
  result.protocol = await Promise.all([raw('{bad'), raw(Buffer.alloc(262145)), raw(Buffer.from([0xff])),
    ...Array.from({ length: 8 }, () => raw('{', false))]);
}
if (context.scenario === 'revoke') {
  process.stdout.write(JSON.stringify({ ready: true }) + '\n');
  await new Promise(resolve => process.stdin.once('data', resolve));
  result.afterRevocation = call('Read', 'docs/allowed.txt');
}
process.stdout.write(JSON.stringify(result) + '\n');
