# Terminal identity, foreground ownership, independent deadlines and terminal-only PIN entry.
import fcntl
import os
import json
import select
import signal
import stat
import termios
import time
from contextlib import contextmanager


def terminal_identity():
    actual, expected = os.fstat(3), os.stat('/dev/tty')
    if not stat.S_ISCHR(actual.st_mode) or actual.st_rdev != expected.st_rdev or not os.isatty(3):
        raise ValueError('INTERACTION_REQUIRED')


def foreground(pgid=None):
    terminal_identity()
    if os.tcgetpgrp(3) != (os.getpgrp() if pgid is None else pgid):
        raise ValueError('CANCELLED' if pgid is not None else 'INTERACTION_REQUIRED')


def guard(pgid, deadline):
    if time.monotonic() >= deadline:
        raise ValueError('TIMEOUT')
    foreground(pgid)


def state():
    foreground()
    attributes = termios.tcgetattr(3)
    attributes[6] = [x if isinstance(x, int) else x[0] for x in attributes[6]]
    return {'attributes': attributes, 'pgid': os.getpgrp()}


def restore(saved):
    terminal_identity()
    attributes = saved['attributes']
    if not isinstance(attributes, list) or len(attributes) != 7 or len(attributes[6]) != termios.NCCS:
        raise ValueError('INVALID_REQUEST')
    attributes[6] = [bytes([x]) for x in attributes[6]]
    termios.tcsetattr(3, termios.TCSANOW, attributes)


def require_lock(path):
    # The inherited lease must still name our inode and this helper's process incarnation.
    try:
        opened, named = os.fstat(4), os.lstat(path)
        owner = json.loads(os.pread(4, 4097, 0))
        with open('/proc/self/stat') as stream:
            process = stream.read()
        with open('/proc/sys/kernel/random/boot_id') as stream:
            boot = stream.read().strip()
        if (not stat.S_ISREG(named.st_mode) or named.st_uid != os.getuid()
            or stat.S_IMODE(named.st_mode) != 0o600 or named.st_nlink != 1
            or (opened.st_dev, opened.st_ino) != (named.st_dev, named.st_ino)
            or owner['pid'] != os.getpid() or owner['bootId'] != boot
            or owner['startTime'] != process[process.rfind(') ') + 2:].split()[19]):
            raise ValueError('CANCELLED')
        fcntl.flock(4, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError('CANCELLED') from None


def release_lock(path):
    # fd 4 is the parent's published, process-incarnation lease, never a pathname-only authority.
    opened = os.fstat(4)
    try:
        named = os.lstat(path)
    except FileNotFoundError:
        return
    if (not stat.S_ISREG(named.st_mode) or named.st_uid != os.getuid() or stat.S_IMODE(named.st_mode) != 0o600
        or named.st_nlink != 1 or (opened.st_dev, opened.st_ino) != (named.st_dev, named.st_ino)):
        raise ValueError('DENIED')
    os.unlink(path)


def signals():
    def cancel(*_):
        raise ValueError('CANCELLED')
    for name in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGTTIN):
        signal.signal(name, cancel)
    # The independent reader must notice a stopped/backgrounded host and restore the terminal.
    signal.signal(signal.SIGTSTP, signal.SIG_IGN)
    signal.signal(signal.SIGTTOU, signal.SIG_IGN)


@contextmanager
def pin(pgid, deadline):
    guard(pgid, deadline)
    previous = termios.tcgetattr(3)
    flags = fcntl.fcntl(3, fcntl.F_GETFL)
    hidden = termios.tcgetattr(3)
    hidden[3] &= ~(termios.ECHO | termios.ECHONL | termios.ICANON)
    hidden[6][termios.VMIN], hidden[6][termios.VTIME] = 0, 0
    secret = bytearray()
    group = os.getpgrp()
    try:
        # Same session, terminal-owning group only during input. Vendor work stays in our own group.
        os.setpgid(0, pgid)
        guard(pgid, deadline)
        fcntl.fcntl(3, fcntl.F_SETFL, flags | os.O_NONBLOCK)
        termios.tcsetattr(3, termios.TCSAFLUSH, hidden)
        os.write(3, b'PIV PIN (one attempt; empty Enter cancels): ')
        while True:
            guard(pgid, deadline)
            ready, _, _ = select.select([3], [], [], min(0.05, max(0, deadline - time.monotonic())))
            guard(pgid, deadline)
            if not ready:
                continue
            try:
                value = os.read(3, 1)
            except BlockingIOError:
                continue
            if not value or value in (b'\n', b'\r'):
                break
            if len(secret) == 8 or not 0x20 <= value[0] <= 0x7e:
                raise ValueError('INVALID_REQUEST')
            secret.extend(value)
        if not secret:
            raise ValueError('CANCELLED')
        if not 6 <= len(secret) <= 8:
            raise ValueError('INVALID_REQUEST')
        os.setpgid(0, group)
        guard(pgid, deadline)
        yield secret
    finally:
        for i in range(len(secret)):
            secret[i] = 0
        # Do not flush input that belongs to the shell after a foreground change.
        termios.tcsetattr(3, termios.TCSANOW, previous)
        fcntl.fcntl(3, fcntl.F_SETFL, flags)
        os.setpgid(0, group)
        os.write(3, b'\n')
