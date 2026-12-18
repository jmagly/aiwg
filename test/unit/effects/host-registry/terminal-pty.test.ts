// Real foreground terminal consent restores terminal mode after answers, interrupts and hangups.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { childTempEnv } from '../../../helpers/child-temp-env.mjs';
it.each(['success', 'wrong-answer', 'ctrl-c', 'hangup', 'sigint', 'sigterm', 'exit', 'post-prompt-sigint'])('restores foreground PTY mode after %s', mode => {
  const home = mkdtempSync(join(tmpdir(), 'registry-pty-'));
  try {
    const target = new URL('../../../../src/effects/host-registry/terminal.ts', import.meta.url).href;
    const cli = readFileSync('bin/aiwg.mjs', 'utf8');
    const cancellation = cli.slice(cli.indexOf('  const abortController = new AbortController();'), cli.indexOf('  // Direct in-process dispatch'));
    const code = `import assert from 'node:assert/strict';
      const {terminalConfirm}=await import(${JSON.stringify(target)});
      ${mode === 'post-prompt-sigint' ? cancellation : ''}
      const signals = ['SIGHUP','SIGINT','SIGTERM','exit'];
      const before = signals.map(signal => process.listeners(signal));
      const checkListeners = () => {
        assert.deepEqual(signals.map(signal => process.listenerCount(signal)), before.map(listeners => listeners.length));
        assert.deepEqual(signals.map(signal => process.listeners(signal)), before);
        console.log('LISTENERS_RESTORED');
      };
      if (${JSON.stringify(mode)} === 'exit') setTimeout(() => process.exit(9), 500);
      try {
        for(const word of ['first','second','third']) { await terminalConfirm('review',word); checkListeners(); }
        console.log('ALL_CONFIRMED');
        ${mode === 'post-prompt-sigint' ? `
        await new Promise(resolve => {
          const deadline = setTimeout(() => { throw new Error('CLI signal handler not reached'); }, 2000);
          abortController.signal.addEventListener('abort', () => {
            assert.equal(abortController.signal.reason, 'sigint');
            console.log('CLI_SIGINT:'+abortController.signal.reason); clearTimeout(deadline); resolve();
          }, { once: true });
        });` : ''}
      }
      catch(error) { checkListeners(); console.log('REFUSED:'+error.message); process.exitCode=6; }`;
    const driver = `import os,pty,sys,select,time,signal,termios
mode=sys.argv[1]
ready,release=os.pipe()
pid,fd=pty.fork()
if pid==0:
 os.close(release); os.read(ready,1); os.close(ready); os.execv(sys.argv[2],sys.argv[2:])
os.close(ready)
original=termios.tcgetattr(fd)
os.write(release,b'1'); os.close(release)
output=b''; sent=set(); deadline=time.monotonic()+6
while time.monotonic()<deadline:
 if not select.select([fd],[],[],.05)[0]: continue
 try: chunk=os.read(fd,65536)
 except OSError: break
 if not chunk: break
 output+=chunk
 for word in [b'first',b'second',b'third']:
  if word not in sent and b'Type '+word+b': ' in output:
   if mode in ['hangup','sigint','sigterm']: os.kill(pid,{'hangup':signal.SIGHUP,'sigint':signal.SIGINT,'sigterm':signal.SIGTERM}[mode])
   elif mode=='exit': pass
   elif mode=='ctrl-c': os.write(fd,b'\\x03')
   elif mode=='wrong-answer': os.write(fd,b'no\\n')
   else: time.sleep(.1); os.write(fd,word+b'\\n')
   sent.add(word)
 if mode=='post-prompt-sigint' and b'ALL_CONFIRMED' in output and b'post' not in sent:
  os.kill(pid,signal.SIGINT); sent.add(b'post')
else: os.kill(pid,signal.SIGKILL)
_,status=os.waitpid(pid,0)
restored=termios.tcgetattr(fd)
sys.stdout.buffer.write(output); sys.stdout.flush()
assert restored==original, 'terminal settings were not restored'
exitcode=os.waitstatus_to_exitcode(status)
assert exitcode==({'success':0,'wrong-answer':6,'ctrl-c':6,'hangup':-signal.SIGHUP,'sigint':-signal.SIGINT,'sigterm':-signal.SIGTERM,'exit':9,'post-prompt-sigint':0}[mode]), exitcode
print('MODE_RESTORED')`;
    const child = spawnSync('python3', ['-c', driver, mode, process.execPath, '--import', 'tsx', '--input-type=module', '-e', code],
      { encoding: 'utf8', cwd: process.cwd(), env: { ...childTempEnv(), PATH: process.env.PATH, HOME: home }, timeout: 10_000 });
    expect(child.status, child.stdout + child.stderr).toBe(0);
    expect(child.stdout).toContain('Type first:');
    expect(child.stdout).toContain('MODE_RESTORED');
    if (['success', 'wrong-answer', 'ctrl-c', 'post-prompt-sigint'].includes(mode)) expect(child.stdout).toContain('LISTENERS_RESTORED');
    if (mode === 'post-prompt-sigint') expect(child.stdout).toContain('CLI_SIGINT:sigint');
    if (mode === 'success') expect(child.stdout).toContain('ALL_CONFIRMED');
    if (['ctrl-c', 'wrong-answer'].includes(mode)) expect(child.stdout).toContain('REFUSED:OPERATOR_CONSENT_DECLINED');
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 15_000);
