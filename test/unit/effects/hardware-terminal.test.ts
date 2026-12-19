// Real POSIX PTY/foreground checks use the helper's terminal-only mode; no module or PCSC access.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { hardwareHelperArgs } from '../../../src/effects/hardware-terminal.js';
const helper = resolve('tools/security/piv/piv-signer.py');
it('refuses fd 3 without a controlling terminal', () => {
  const result = spawnSync('/usr/bin/python3', [helper, '--check-terminal'], { env: childTempEnv(), stdio: ['ignore', 'pipe', 'pipe', 'ignore'], timeout: 2000 });
  expect(result.status).toBe(1); expect(result.stdout.length).toBe(0); expect(result.stderr.length).toBe(0);
});
it.each(['foreground', 'background', 'not-tty'])('measures a real %s terminal and restores echo', mode => {
  const directory = mkdtempSync(join(tmpdir(), 'piv-tty-'));
  try {
    const source = `import {openHardwareTerminal} from ${JSON.stringify(new URL('../../../src/effects/hardware-terminal.ts', import.meta.url).href)};
      const handle=openHardwareTerminal({path:'/usr/bin/python3'},[${JSON.stringify(helper)}]); handle.close();`;
    const driver = `import os,pty,sys,termios,signal
pid,fd=pty.fork()
if pid==0:
 if sys.argv[1]=='background':
  child=os.fork()
  if child==0: os.setpgid(0,0)
  else:
   _,status=os.waitpid(child,0); os._exit(os.waitstatus_to_exitcode(status))
 if sys.argv[1]=='not-tty':
  os.close(0); os.open('/dev/null',os.O_RDONLY)
 os.execv(sys.argv[2],sys.argv[2:])
original=termios.tcgetattr(fd)
output=b''
while True:
 try: data=os.read(fd,8192)
 except OSError: break
 if not data: break
 output+=data
_,status=os.waitpid(pid,0)
assert termios.tcgetattr(fd)==original
code=os.waitstatus_to_exitcode(status)
if sys.argv[1] in ['foreground','not-tty']: assert code==0,output
else: assert code!=0,output
print('RESTORED')`;
    // A non-tty stdin still has a valid /dev/tty: only the controlling terminal matters.
    const expectedMode = mode;
    const result = spawnSync('/usr/bin/python3', ['-c', driver, expectedMode, process.execPath, '--import', 'tsx', '--input-type=module', '-e', source],
      { cwd: process.cwd(), env: childTempEnv(), encoding: 'utf8', timeout: 5000 });
    expect(result.status, result.stdout + result.stderr).toBe(0); expect(result.stdout).toContain('RESTORED');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
it.each(['helper', 'ykman', 'module', 'terminal-dependency', 'pkcs11-dependency'])('refuses missing or ambiguous %s closure', field => {
  const tool: any = { dependencies: ['piv-signer.py', 'piv-terminal.py', 'piv-pkcs11.py', 'ykman'].map(name => ({ path: '/piv/' + name })) };
  const module: any = { path: '/lib/libykcs11.so.2' };
  if (field === 'helper') tool.dependencies.push({ path: '/other/piv-signer.py' });
  if (field === 'ykman') tool.dependencies.pop();
  if (field === 'terminal-dependency') tool.dependencies.splice(1, 1);
  if (field === 'pkcs11-dependency') tool.dependencies.splice(2, 1);
  if (field === 'module') module.path = '/lib/opensc-pkcs11.so';
  expect(() => hardwareHelperArgs(tool, module)).toThrow('HARDWARE_TOOL_CLOSURE_REQUIRED');
});

it('uses isolated Python and only the fixed registered closure arguments', () => {
  const tool: any = { dependencies: ['piv-signer.py', 'piv-terminal.py', 'piv-pkcs11.py', 'ykman'].map(name => ({ path: '/piv/' + name })) };
  expect(hardwareHelperArgs(tool, { path: '/lib/libykcs11.so.2' } as any)).toEqual(['-I', '-B', '-S', '/piv/piv-signer.py', '/lib/libykcs11.so.2', '/piv/ykman']);
});
