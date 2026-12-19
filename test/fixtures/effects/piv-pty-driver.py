# Real PTY job control and signals; fake vendor calls never reach a device or PCSC.
import fcntl
import json
import os
import pty
import select
import signal
import sys
import termios
import time

mode, directory, node, harness = sys.argv[1:]
master, slave = pty.openpty()
notify_read, notify_write = os.pipe()


def until(check, budget=4):
    end = time.monotonic() + budget
    while not check():
        if time.monotonic() >= end:
            raise AssertionError('observation timeout: ' + mode)
        time.sleep(0.01)


def exists(name):
    return os.path.exists(os.path.join(directory, name))


def number(name):
    with open(os.path.join(directory, name)) as stream:
        return int(stream.read())


def unlocked():
    security = os.path.join(directory, '.config/aiwg/security')
    return os.path.isdir(security) and not any(n.endswith('.lock') for n in os.listdir(security))


def echo():
    return bool(termios.tcgetattr(0)[3] & termios.ECHO)


shell = os.fork()
if shell == 0:
    os.close(master)
    os.close(notify_read)
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    for fd in (0, 1, 2):
        os.dup2(slave, fd)
    if slave > 2:
        os.close(slave)
    signal.signal(signal.SIGTTOU, signal.SIG_IGN)
    original = termios.tcgetattr(0)
    job = os.fork()
    if job == 0:
        os.setpgid(0, 0)
        os.kill(os.getpid(), signal.SIGSTOP)
        # Keep Node's automatic stdio TTY reset out of the assertion: the real controlling
        # terminal is still opened explicitly on fd 3 by the production owner.
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2): os.dup2(null, fd)
        os.close(null)
        os.execv(node, [node, '--import', 'tsx', harness, directory, mode])
    os.waitpid(job, os.WUNTRACED)
    os.tcsetpgrp(0, job)
    os.kill(job, signal.SIGCONT)
    try:
        until(lambda: exists('helper.pid') and not echo())
        helper = number('helper.pid')
        security = os.path.join(directory, '.config/aiwg/security')
        lease = next(n for n in os.listdir(security) if n.endswith('.lock'))
        with open(os.path.join(security, lease)) as stream:
            owner = json.load(stream)
        assert owner['pid'] == helper and owner['startTime'].isdigit(), 'helper must own lease'
        if mode in ('ctrl-z', 'background'):
            if mode == 'ctrl-z':
                os.write(notify_write, b'z')
                # A shell only retakes the terminal after observing the job stop.
                stopped, status = os.waitpid(job, os.WUNTRACED)
                assert stopped == job and os.WIFSTOPPED(status)
            else:
                os.kill(job, signal.SIGSTOP)
                os.waitpid(job, os.WUNTRACED)
            os.tcsetpgrp(0, os.getpgrp())
            os.write(notify_write, b'i')
            until(lambda: echo() and unlocked())
            ready, _, _ = select.select([0], [], [], 2)
            assert ready and os.read(0, 100) == b'git log\n', 'helper consumed shell input'
            next_prompt = termios.tcgetattr(0); next_prompt[3] &= ~termios.ECHO
            termios.tcsetattr(0, termios.TCSANOW, next_prompt)
            os.kill(job, signal.SIGCONT)
        elif mode in ('deadline', 'operation-deadline'):
            os.kill(job, signal.SIGSTOP)
            os.waitpid(job, os.WUNTRACED)
            until(lambda: echo() and unlocked(), 2)
            os.kill(job, signal.SIGCONT)
        elif mode == 'ctrl-c':
            os.write(notify_write, b'c')
        elif mode == 'crash':
            os.kill(job, signal.SIGKILL)
            os.kill(helper, signal.SIGKILL)
            if exists('descendant.pid'): os.kill(number('descendant.pid'), signal.SIGKILL)
            os.waitpid(job, 0)
            assert not unlocked()
            # SIGKILL is uncatchable: a shell recovers its own terminal; the next acquire recovers the lease.
            os.tcsetpgrp(0, os.getpgrp())
            termios.tcsetattr(0, termios.TCSANOW, original)
            acquire = os.fork()
            if acquire == 0:
                os.execv(node, [node, '--import', 'tsx', harness, directory, 'acquire'])
            _, status = os.waitpid(acquire, 0)
            assert os.waitstatus_to_exitcode(status) == 0
        elif mode == 'success':
            os.write(notify_write, b'p')
        else:
            target = helper if mode.startswith('helper-') else job
            name = mode.removeprefix('helper-')
            if mode.startswith('helper-'):
                os.kill(job, signal.SIGSTOP); os.waitpid(job, os.WUNTRACED)
            os.kill(target, {'sigint': signal.SIGINT, 'sigterm': signal.SIGTERM, 'sighup': signal.SIGHUP}[name])
            if mode.startswith('helper-'):
                until(lambda: echo() and unlocked(), 2)
                os.kill(job, signal.SIGCONT)
        if mode != 'crash':
            until(lambda: os.waitpid(job, os.WNOHANG)[0] == job, 6)
        if mode in ('ctrl-z', 'background'):
            assert not echo(), 'resumed old job restored a snapshot over a new prompt'
            termios.tcsetattr(0, termios.TCSANOW, original)
        assert echo(), 'echo not restored'
        assert unlocked(), 'device lock not released'
        if mode != 'success':
            assert not exists('login'), 'unexpected C_Login'
        else:
            with open(os.path.join(directory, 'login')) as stream:
                assert stream.read() == 'one'
        if mode in ('ctrl-z', 'background', 'deadline', 'operation-deadline'):
            with open(os.path.join(directory, 'result')) as stream:
                assert ('TIMEOUT' if mode in ('deadline', 'operation-deadline') else 'CANCELLED') in stream.read()
        for pid in [helper] + ([number('descendant.pid')] if exists('descendant.pid') else []):
            def dead():
                try:
                    with open('/proc/' + str(pid) + '/stat') as stream:
                        return ') Z ' in stream.read()
                except FileNotFoundError:
                    return True
            until(dead, 2)
        print('RESTORED RELEASED NO_DEVICE', flush=True)
        os._exit(0)
    except BaseException as error:
        print(repr(error), os.listdir(directory), flush=True)
        for who in (job, number('helper.pid') if exists('helper.pid') else job):
            try:
                with open('/proc/'+str(who)+'/stat') as stream: print(stream.read(),flush=True)
            except OSError: pass
        if exists('result'):
            with open(os.path.join(directory, 'result')) as stream: print(stream.read(), flush=True)
        os._exit(1)
    finally:
        termios.tcsetattr(0, termios.TCSANOW, original)

os.close(slave)
os.close(notify_write)
output = bytearray()
end = time.monotonic() + 14
status = None
try:
    while time.monotonic() < end:
        ready, _, _ = select.select([master, notify_read], [], [], 0.1)
        for fd in ready:
            if fd == notify_read:
                for command in os.read(fd, 100):
                    os.write(master, {ord('z'): b'\x1a', ord('i'): b'git log\n', ord('c'): b'\x03', ord('p'): b'fixture\n'}[command])
            else:
                try:
                    output.extend(os.read(master, 8192))
                except OSError:
                    pass
        done, status = os.waitpid(shell, os.WNOHANG)
        if done:
            break
    else:
        raise AssertionError('PTY scenario timed out')
    assert os.waitstatus_to_exitcode(status) == 0, output.decode(errors='replace')
    print(json.dumps({'scenario': mode, 'restored': True, 'released': True}))
finally:
    # Independent cleanup is mandatory even when a security mutation defeats a guard.
    for name in ('parent.pid', 'helper.pid', 'descendant.pid'):
        if exists(name):
            pid = number(name)
            for target in (-pid, pid):
                try:
                    os.kill(target, signal.SIGKILL)
                except ProcessLookupError:
                    pass
    try:
        os.kill(shell, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.close(master)
