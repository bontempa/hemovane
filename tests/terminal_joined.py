#!/usr/bin/env python3
"""Exercise joined collectors against loopback fixtures, never a user's settings."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import select
import subprocess as sp
import tempfile
import threading
import time

from live_pty import BINARY, Terminal


class Fixture(BaseHTTPRequestHandler):
    received = []
    fail = False

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        self.received.append(self.path)
        data = b''
        status = 200
        if self.path == '/api/chat':
            assert json.loads(body)['model'] == 'sample'
            time.sleep(.5)
            if self.fail:
                status = 503
            else:
                text = 'STATUS: OK\n' + 'The test machine is up. ' * 70 + 'LAST.'
                data = json.dumps({'message': {'content': text}, 'done': True}).encode()
        elif self.path == '/reject':
            status = 503
        self.send_response(status)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@contextmanager
def screen(*args):
    t = Terminal(160, 50, *args)
    try:
        yield t
    finally:
        if t.proc.poll() is None:
            t.proc.terminate()
            t.proc.wait(6)


@contextmanager
def server(config, port, *args):
    p = sp.Popen([BINARY, '--config', config, '--serve', '--bind', '127.0.0.1',
                  '--port', str(port), *args], stderr=sp.PIPE)
    try:
        assert select.select([p.stderr], [], [], 10)[0]
        line = p.stderr.readline()
        assert b'listening' in line, line
        yield
    finally:
        if p.poll() is None:
            p.terminate()
            p.wait(6)


def peers(tmp):
    conf = tmp / 'empty'
    conf.touch()
    auth = tmp / 'hashed'
    auth.touch(mode=0o600)
    password = secrets.token_hex(16).encode()
    with screen('--hash-password') as t:
        for prompt, value in [(b'Name:', b'reader'), (b'Password:', password),
                              (b'Repeat password:', password)]:
            raw = b''
            while prompt not in raw:
                assert select.select([t.fd], [], [], 5)[0]
                raw += os.read(t.fd, 1024)
            assert password not in raw
            os.write(t.fd, value + b'\r')
        assert t.proc.wait(12) == 0
        line = os.read(t.fd, 4096).strip()
        assert password not in line and line.startswith(b'reader:')
        auth.write_bytes(line + b'\n')
        os.close(t.fd)
    url = 'http://127.0.0.1:61368'
    with server(conf, 61367), server(conf, 61368, '--password-file', auth):
        rejected = sp.run([BINARY, '--config', conf, '--connect', url, '--password-file', auth,
                           '--once'], capture_output=True, timeout=8)
        assert rejected.returncode and b'plain name:password' in rejected.stderr
        with screen('--connect', url, '--user', 'reader') as t:
            assert select.select([t.fd], [], [], 6)[0]
            assert b'Password' in os.read(t.fd, 2048)
            os.write(t.fd, password + b'\r')
            assert password.decode() not in t.frame(expect='remote')
            t.finish(b'q')
        print('hashed server, prompted viewer, rejected viewer hash')
        peers = tmp / 'peers'
        peers.write_text('[peers]\ninterval = 1\n' + ''.join(
            f'[peer {name}]\nurl = http://127.0.0.1:{port}\n'
            for name, port in [('alpha', 61367), ('beta', 61368), ('gamma', 61370)]))
        with screen('--browse', '--config', peers, '--interval', '1') as t:
            for _ in range(6):
                rows = [l for l in t.frame().splitlines() if any(n in l for n in ('alpha','beta','gamma'))]
                if len(rows) == 3 and all(x in l for l, x in zip(rows, ['online','locked','offline'])):
                    break
            else:
                raise AssertionError(rows)
            print(*rows, sep='\n')
            t.frame(b'\r', 'remote')
            t.frame(b'q', 'machines')
            t.finish(b'q')


def checks(tmp):
    conf = tmp / 'checks'
    conf.write_text('[ai]\nprovider = ollama\nmodel = sample\nmin_interval = 1\nurl = http://127.0.0.1:61371\n')
    with screen('--config', conf) as t:
        t.frame()
        assert not Fixture.received
        t.resize(80, 12)
        t.frame(b'H', 'Writing health report')
        t.frame(expect='Report ready: ok')
        t.frame(b'\x1b[F', 'LAST.')
        t.frame(b'\x1b')
        time.sleep(1.1)
        Fixture.fail = True
        t.frame(b'H', 'Writing health report')
        t.frame(expect='Request failed')
        t.frame(b'\x1b')
        t.finish(b'q')
    assert Fixture.received == ['/api/chat'] * 2
    print('Ollama: on request only, writing, long report, End, failure')
    export = '[export sample]\nkind = http\nurl = http://127.0.0.1:61371/ok\ninterval = 1\n'
    conf.write_text(export)
    p = sp.run([BINARY, '--config', conf, '--quiet', '--stop-after', '3', '--interval', '1'],
               capture_output=True, timeout=10)
    assert not p.returncode and not p.stdout and not p.stderr, p.stderr
    delivered = Fixture.received.count('/ok')
    print('quiet, three samples: HTTP deliveries', delivered)
    conf.write_text(export + export.replace('sample', 'failedone').replace('/ok', '/reject') +
                    '[vms]\nvirsh = yes\nmultipass = yes\n')
    for name, body in [('virsh', "case \"$*\" in *list*) printf '%s\\n' '-----' ' 1 alpha-vm  running';; *) echo \"Domain: 'alpha-vm'\";; esac"),
                       ('multipass', "echo '{\"info\":{\"beta-vm\":{\"state\":\"Running\",\"cpu_count\":\"2\"}}}'")]:
        script = tmp / name
        script.write_text('#!/bin/sh\n' + body + '\n')
        script.chmod(0o700)
    os.environ['PATH'] = str(tmp) + os.pathsep + os.environ['PATH']
    with screen('--config', conf, '--interval', '1', '--top', '0') as t:
        for _ in range(6):
            rows = [l for l in t.frame().splitlines() if any(n in l for n in ('alpha-vm','beta-vm','sample','failedone'))]
            text = ' '.join(rows)
            if all(n in text for n in ['alpha-vm','beta-vm','sample','failedone','sent','failed ']):
                break
        else:
            raise AssertionError(rows)
        print(*rows, sep='\n')
        t.finish(b'q')
    assert delivered == 3, delivered


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as folder:
        peers(Path(folder))
        with ThreadingHTTPServer(('127.0.0.1', 61371), Fixture) as http:
            threading.Thread(target=http.serve_forever, daemon=True).start()
            try:
                checks(Path(folder))
            finally:
                http.shutdown()
