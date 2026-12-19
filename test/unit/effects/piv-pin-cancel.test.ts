// Empty Enter cancels the actual terminal PIN context before login; fake OS calls never open a terminal.
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
it.each(['cancel', 'success'])('terminal PIN context: %s, with echo restoration and no transcript', mode => {
  const path = resolve('tools/security/piv/piv-terminal.py');
  const code = `import importlib.util
spec=importlib.util.spec_from_file_location('terminal',${JSON.stringify(path)})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.terminal_identity=lambda:None
m.os.tcgetpgrp=lambda _:7
m.os.getpgrp=lambda:7
m.os.setpgid=lambda *_:None
m.fcntl.fcntl=lambda *_:0
m.select.select=lambda *_:([3],[],[])
sets=[];writes=[];entered=False;secret=None
m.termios.tcgetattr=lambda fd:[0,0,0,0,0,0,[0]*32]
m.termios.tcsetattr=lambda *args:sets.append(args)
values=iter(b'\\n' if ${JSON.stringify(mode)}=='cancel' else b'fixture\\n')
m.os.read=lambda *args:bytes([next(values)])
m.os.write=lambda fd,value:writes.append(value)
try:
 with m.pin(7,m.time.monotonic()+1) as value:
  entered=True;secret=value
  assert bytes(value)==b'fixture'
except ValueError as error:
 assert ${JSON.stringify(mode)}=='cancel' and str(error)=='CANCELLED'
else:
 assert ${JSON.stringify(mode)}=='success'
assert entered==(${JSON.stringify(mode)}=='success')
if secret is not None: assert not any(secret)
assert len(sets)==2
assert b'fixture' not in b''.join(writes)
assert b'empty Enter cancels' in writes[0]
`;
  const result = spawnSync('/usr/bin/python3', ['-B', '-c', code], { env: childTempEnv(), encoding: 'utf8', timeout: 3000 });
  expect(result.status, result.stderr).toBe(0); expect(result.stdout).toBe('');
});
it('checks foreground again after poll and before attempting a byte read', () => {
  const path = resolve('tools/security/piv/piv-terminal.py');
  const code = `import importlib.util
spec=importlib.util.spec_from_file_location('terminal',${JSON.stringify(path)})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.terminal_identity=lambda:None
group=[7];reads=[];sets=[]
m.os.tcgetpgrp=lambda _:group[0]
m.os.getpgrp=lambda:7
m.os.setpgid=lambda *_:None
m.fcntl.fcntl=lambda *_:0
m.termios.tcgetattr=lambda fd:[0,0,0,0,0,0,[0]*32]
m.termios.tcsetattr=lambda *args:sets.append(args)
m.os.write=lambda *_:None
def poll(*_):
 group[0]=8
 return ([3],[],[])
def read(*_):
 reads.append(True)
 raise AssertionError('byte read attempted after foreground change')
m.select.select=poll;m.os.read=read
try:
 with m.pin(7,m.time.monotonic()+1): raise AssertionError('PIN accepted')
except ValueError as error: assert str(error)=='CANCELLED'
assert reads==[] and len(sets)==2
`;
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-S', '-c', code], { env: childTempEnv(), encoding: 'utf8', timeout: 3000 });
  expect(result.status, result.stderr).toBe(0);
});
