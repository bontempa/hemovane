#!/usr/bin/env python3
"""Usage: python tests/live_pty.py [binary [dump-directory]]. Only act on verified, disposable sleep children."""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

BINARY = sys.argv[1] if len(sys.argv) > 1 else './hemovane'
DUMPS = Path(sys.argv[2]) if len(sys.argv) > 2 else None
HOME, END = b'\x1b[H', b'\x1b[J'
SGR = re.compile(rb'\x1b\[[0-9;]+m')


class Terminal:
    def __init__(self, width, height, *args, color=False):
        self.fd, slave = pty.openpty()
        self.orig = termios.tcgetattr(slave)
        self.resize(width, height)
        self.color = color
        env = dict(os.environ, NO_COLOR='1')
        if color:
            env.pop('NO_COLOR', None)
        def tty():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        self.config = tempfile.NamedTemporaryFile(dir=os.environ.get('TMPDIR'))
        flags = [] if '--config' in args else ['--config', self.config.name]
        self.proc = subprocess.Popen([BINARY, *flags, '--interval', '60', *args], stdin=slave,
                                     stdout=slave, stderr=slave, env=env, preexec_fn=tty)
        os.close(slave)

    def resize(self, width, height):
        self.width, self.height = width, height
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))

    def frame(self, key=b'', expect=''):
        if key:
            os.write(self.fd, key)
        raw = b''
        until = time.monotonic() + 6
        while END not in raw:
            assert select.select([self.fd], [], [], max(0, until-time.monotonic()))[0], (key, raw)
            raw += os.read(self.fd, 65536)
        data = raw.split(HOME)[-1].split(END)[0]
        if not self.color:
            assert not SGR.search(data)
        else:
            assert SGR.search(data)
        assert data.endswith(b'\x1b[K'), 'carriage return before ED would erase the footer'
        clean = SGR.sub(b'', data).replace(b'\x1b[K', b'').replace(b'\r\n', b'\n').decode()
        lines = clean.split('\n')
        assert len(lines) == self.height, (key, len(lines), self.height, clean)
        for line in lines:
            assert len(line) < self.width and all(ord(c) >= 32 for c in line), repr(line)
        assert expect in clean, (key, expect, clean)
        return clean

    def finish(self, stop):
        if stop is None:
            pass
        elif isinstance(stop, bytes):
            os.write(self.fd, stop)
        else:
            self.proc.send_signal(stop)
        assert self.proc.wait(timeout=5) == 0
        assert termios.tcgetattr(self.fd) == self.orig
        os.close(self.fd)
        self.config.close()


def exercise(t):
    for key, order in zip(b'cmpnuti', ['cpu','memory','pid','name','user','time','io']):
        t.frame(bytes([key]), '[' + order + ']')
    t.frame(b' ', 'paused')
    t.frame(b' ')
    t.frame(b'h', 'TERM')
    t.frame(b'\x1b', 'cpu%')
    t.frame(b'v', 'sections')
    for c in b'abcdefghijklmnopqrstuvwx':
        t.frame(bytes([c]), chr(c) + ' -')
        t.frame(bytes([c]), chr(c) + ' +')
    t.frame(b'\r', 'cpu%')
    for key in b'1rbd[dfag':
        t.frame(bytes([key]))
    t.frame(b'\r', 'processes')
    t.frame(b'\x1b')
    for key in b'gaf]dbr1':
        t.frame(bytes([key]))
    for key in [b'\x1b[B', b'\x1b[A', b'\x1b[6~', b'\x1b[5~', b'\x1b[F', b'\x1bOH', b'\x1b[C', b'\x1b[D']:
        t.frame(key, '>')
    os.write(t.fd, b'\x1b')
    time.sleep(.015)
    os.write(t.fd, b'[')
    time.sleep(.015)
    t.frame(b'B', '>')
    t.frame(b'\r', 'details')
    t.frame(b'\x1b')
    t.frame('/typé'.encode(), 'typé_')
    t.frame(b'\x7f', 'typ_')
    t.frame(b'\x15NO-MATCH-823967\r', 'no matches')
    t.frame(b'\x1b', 'cpu%')


def new_keys(t):
    t.frame(b'0', 'Whole machine')
    t.frame(b'0', 'Per core')
    assert re.search(r'hemovane  \d\d:\d\d:\d\d', t.frame(b'N'))
    t.frame(b'N')
    t.frame(b's', '[memory]')
    t.frame(b'c', '[cpu]')
    t.frame(b'//(a*)*b/\r', 'CPU ')
    t.frame(b'M', 'Filter range reset')
    t.frame(b'E')
    t.frame(b'//[/\r', 'missing ]')
    t.frame(b'\x1b')
    t.frame(b'h', 'help')
    t.frame(b'\x1b[6~')
    t.frame(b'\x1b[5~', 'c cpu')
    t.frame(b'\x1b[F', 'Enter open')
    t.frame(b'\x1b[H', 'c cpu')
    t.frame(b'\x1b')
    t.frame(b'A', '[auto:')
    t.frame(b'o', '[core]')
    t.frame(b'c', '[cpu]')
    t.frame(b'K', 'threads hidden')
    t.frame(b'K', 'threads shown')
    assert 'cpu%' not in t.frame(b'2')
    t.frame(b'2', 'cpu%')
    t.frame(b'6', 'Mean graphics')
    t.frame(b'6', 'Individual graphics')
    for key in b'TUUTFF':
        t.frame(bytes([key]))
    t.frame(b'>', 'cmd')
    t.frame(b'\x1b[C', 'cmd')
    t.frame(b'\x1b[D', 'cmd')
    t.frame(b'<', 'cmd')
    t.frame(b'a', 'name')
    t.frame(b'\x1b[14~', 'filter /')
    t.frame(b'NO-MATCH-823967\r', 'no matches')
    t.frame(b'E', 'cpu%')
    t.frame(b'H', '[ai]')
    t.frame(b'\x12', 'cpu%')
    t.frame(b'\x1b[15~', 'cpu%')
    t.frame(b'v', 'sections')
    for _ in range(6):
        t.frame(b'\x1b[B')
    for key in b'yzABCDEF':
        t.frame(bytes([key]), chr(key) + ' -')
        t.frame(bytes([key]), chr(key) + ' +')
    t.frame(b'\r', 'cpu%')


def actions(tmp, ignore):
    # Linux sets comm to the symlink basename on exec. Include an escape byte.
    name = 'hv' + str(os.getpid()) + ('b' if ignore else 'a')
    link = tmp / (name + '\x1bX')
    link.symlink_to('/bin/sleep')
    child = subprocess.Popen([str(link), '90'], preexec_fn=(lambda: signal.signal(signal.SIGTERM, signal.SIG_IGN)) if ignore else None)
    try:
        t = Terminal(120, 40)
        t.frame()
        frame = t.frame(b' /' + name.upper().encode() + b'*\r', name+'?X')
        def verify(data):
            selected = re.search(r'^>\s*(\d+)\s', data, re.M)
            assert child.poll() is None and selected and int(selected[1]) == child.pid, data
        verify(frame)
        nice = os.getpriority(os.PRIO_PROCESS, child.pid)
        data = t.frame(b'-', 'nice ' + str(nice+1))
        assert os.getpriority(os.PRIO_PROCESS, child.pid) == nice+1
        verify(data)
        data = t.frame(b'+')
        assert 'Permission denied' in data or os.getpriority(os.PRIO_PROCESS, child.pid) == nice
        verify(data)
        t.frame(b'ky', 'Send TERM?')
        verify(t.frame(b'n'))
        confirm = t.frame(b'k', 'Send TERM?')
        assert f'{child.pid}  {name}?X' in confirm and 'user ' in confirm
        sent = t.frame(b'y', 'TERM sent')
        if ignore:
            time.sleep(1.1)
            verify(sent)
            confirm = t.frame(b'k', 'Send KILL?')
            assert f'{child.pid}  {name}?X' in confirm
            t.frame(b'y', 'KILL sent')
        assert child.wait(timeout=3) == (-9 if ignore else -15)
        t.finish(b'q')
        print('sleep', child.pid, 'priority and exit', child.returncode)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


if __name__ == '__main__':
    for w, h, stop in [(200,60,b'q'), (120,40,b'\x03'), (80,24,signal.SIGTERM), (40,12,signal.SIGHUP)]:
        term = Terminal(w, h, color=w == 200)
        text = term.frame(expect='cpu%')
        if DUMPS:
            (DUMPS/f'terminal-{w}x{h}.txt').write_text(text+'\n')
        new_keys(term)
        if w == 120:
            exercise(term)
            for width, height in [(40,12), (80,24), (200,60), (120,40)]:
                term.resize(width,height)
                term.frame(expect='cpu%')
        term.finish(stop)
        style = Terminal(w, h, '--sort', 'core', '--no-cursor', '--arrow-sort', '--ascii',
                         '--no-bold', '--whole', '--focus', 'sleep', '--disk', 'latency', '--clock', '%T')
        snapshot = style.frame(expect='[core]')
        assert snapshot.isascii() and not re.search(r'^>\s*\d+', snapshot, re.M)
        style.frame(b'\x1b[C', '[cpu]')
        style.frame(b'\x1b[D', '[core]')
        assert 'details' not in style.frame(b'\r').splitlines()[0]
        style.finish(b'q')
        for other in (b'q', b'\x03', signal.SIGTERM, signal.SIGHUP):
            if other != stop:
                extra = Terminal(w, h)
                extra.frame(expect='cpu%')
                extra.finish(other)
        print(w, h, 'restored after q, Ctrl-C, SIGTERM and SIGHUP')
    limited = Terminal(80, 24, '--stop-after', '1')
    limited.frame(expect='cpu%')
    limited.finish(None)
    browser = Terminal(80, 24, '--browse')
    browser.frame(expect='machines')
    browser.frame(b'2', '[state]')
    browser.frame(b'3', '[online first]')
    browser.frame(b'1', '[name]')
    browser.frame(b'\x1b[B')
    browser.frame(b'\x1b[A')
    browser.finish(b'q')
    remote = Terminal(80, 24, '--connect', 'http://127.0.0.1:61369')
    remote.frame(expect='not answering')
    remote.frame(b'k', 'not answering')
    assert 'TERM' not in remote.frame(b'h', 'help')
    remote.frame(b'\x1b')
    remote.finish(b'\x1b')
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as path:
        actions(Path(path), False)
        actions(Path(path), True)
