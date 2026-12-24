#!/usr/bin/env python3
"""Local end-to-end check of authenticated, read-only terminal clients.

Pass --peers after the binary to check the linked peer collector as well.
"""
import json
import os
from pathlib import Path
import secrets
import select
import subprocess
import sys
import tempfile

from live_pty import BINARY, Terminal


def test_clients(tmp):
    config = tmp / 'empty.conf'
    config.touch()
    auth = tmp / 'access'
    auth.touch(mode=0o600)
    password = secrets.token_hex(16)
    auth.write_text('reader:' + password + '\n')
    address = 'http://127.0.0.1:61366'
    client = ['--connect', address, '--password-file', str(auth)]
    server = subprocess.Popen([BINARY, '--serve', '--config', config, '--bind', '127.0.0.1',
                               '--port', '61366', '--password-file', auth], stderr=subprocess.PIPE)
    try:
        assert select.select([server.stderr], [], [], 12)[0]
        note = server.stderr.readline()
        assert b'listening' in note, note
        plain = subprocess.run([BINARY, '--connect', address, '--json'], capture_output=True, timeout=8)
        assert plain.returncode and not plain.stdout
        data = subprocess.check_output([BINARY, *client, '--lines-json', 'cpu.user,memory.used',
                                        '--stop-after', '1'], timeout=8)
        assert json.loads(data)['memory.used'] > 0
        t = Terminal(120, 40, *client)
        t.frame(expect='remote')
        assert 'TERM' not in t.frame(b'h', 'help')
        t.frame(b'\x1b')
        t.finish(b'q')
        prompt = Terminal(120, 40, '--connect', address, '--user', 'reader')
        assert select.select([prompt.fd], [], [], 6)[0]
        assert b'Password' in os.read(prompt.fd, 2048)
        os.write(prompt.fd, password.encode() + b'\r')
        assert password not in prompt.frame(expect='remote')
        prompt.finish(b'q')
        print('loopback: prompted user, password file, JSON lines, read-only live client')
        if '--peers' in sys.argv:
            peers = tmp / 'peers.conf'
            peers.write_text(f'[peer example]\nurl = {address}\npassword_file = {auth}\n')
            t = Terminal(120, 40, '--browse', '--config', str(peers))
            t.frame(expect='example')
            t.frame(b'\r', 'remote')
            t.frame(b'q', 'machines')
            t.finish(b'q')
            print('peer list, open, return, quit')
    finally:
        if server.poll() is None:
            server.terminate()
            server.wait(6)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as folder:
        test_clients(Path(folder))
