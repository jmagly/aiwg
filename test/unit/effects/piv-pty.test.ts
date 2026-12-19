// Exercise stopped jobs, terminal signals, independent timeout and crash recovery on real Linux PTYs.
import { expect, it } from 'vitest';
import { copyFileSync, chmodSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
it.each(['success', 'ctrl-z', 'background', 'deadline', 'operation-deadline', 'ctrl-c', 'sigterm', 'sighup', 'helper-sigint', 'helper-sigterm', 'helper-sighup', 'crash'])(
  'real PTY %s restores echo and releases the lock with no unintended login', mode => {
    const directory = mkdtempSync(join(tmpdir(), 'piv-job-control-'));
    try {
      for (const name of ['piv-signer.py', 'piv-terminal.py']) { copyFileSync(join('tools/security/piv', name), join(directory, name)); chmodSync(join(directory, name), 0o600); }
      // Shorten only the fixture's budget; production has no timeout override or test switch.
      if (mode === 'deadline') writeFileSync(join(directory, 'piv-signer.py'), readFileSync(join(directory, 'piv-signer.py'), 'utf8').replace('time.monotonic() + 60', 'time.monotonic() + 0.3'));
      for (const name of ['ykman', 'libykcs11.so']) writeFileSync(join(directory, name), 'never executed', { mode: 0o600 });
      writeFileSync(join(directory, 'piv-pkcs11.py'), `import os,signal,time
from pathlib import Path
root=Path(__file__).parent
class Piv:
 def __init__(self,*_):
  (root/'helper.pid').write_text(str(os.getpid()))
  self.spki=bytes.fromhex('302a300506032b6570032100')+bytes([1])*32
  child=os.fork()
  if child==0:
   for fd in range(5):
    try: os.close(fd)
    except OSError: pass
   signal.signal(signal.SIGTERM,signal.SIG_IGN)
   while True: time.sleep(1)
  (root/'descendant.pid').write_text(str(child))
 def sign(self,data,secret,guard):
  guard()
  (root/'login').write_text('one')
  return bytes([2])*64
 def close(self): pass
`, { mode: 0o600 });
      const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-S', resolve('test/fixtures/effects/piv-pty-driver.py'), mode, directory,
        process.execPath, resolve('test/fixtures/effects/piv-pty-parent.mts')], { env: childTempEnv(), encoding: 'utf8', timeout: 18000 });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ scenario: mode, restored: true, released: true });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 20000);
