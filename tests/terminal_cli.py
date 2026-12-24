#!/usr/bin/env python3
"""Exercise terminal output without reading the user's settings."""
import csv
import getpass
import io
import json
import os
from pathlib import Path
import pty
import shutil
import socket
import subprocess as sp
import sys
import tempfile

exe = sys.argv[1] if len(sys.argv) > 1 else './hemovane'


def run(*args, status=0):
    p = sp.run([exe, *args], text=True, capture_output=True, timeout=12)
    assert p.returncode == status, (args, p.returncode, p.stderr)
    return p.stdout if not status else p.stderr


def fetch_tty(config, no_color):
    master, slave = pty.openpty()
    env = os.environ.copy()
    env.pop('NO_COLOR', None)
    if no_color:
        env['NO_COLOR'] = ''
    try:
        proc = sp.Popen([exe, '--config', config, '--fetch'], stdout=slave, env=env)
        assert proc.wait(timeout=6) == 0
        assert (b'\x1b[' in os.read(master, 8192)) != no_color
    finally:
        os.close(slave)
        os.close(master)


def checks(tmp):
    config = tmp / 'empty.conf'
    config.touch()
    base = ['--config', config]
    for shell, probe in [('bash', 'complete -p hemovane'),
                         ('zsh', 'whence -w _hemovane'),
                         ('fish', 'complete -C "hemovane --li"')]:
        script = run('--completion', shell)
        assert '--fetch' in script or '-l fetch' in script
        if shutil.which(shell):
            init = 'autoload -U compinit; compinit -D\n' if shell == 'zsh' else ''
            output = sp.check_output([shell, '-c', init + script + '\n' + probe], text=True)
            assert 'hemovane' in output or '--lines' in output
            print('loaded', shell)
    keys = 'cpu.user,memory.percent,network,load'
    common = [*base, '--interval', '1', '--stop-after', '2']
    data = run(*common, '--lines-csv', keys)
    table = list(csv.reader(io.StringIO(data)))
    assert table[0] == keys.split(',') and len(table) == 3
    for row in table[1:]:
        assert len(row) == 4 and 0 <= float(row[1]) <= 100
        json.loads(row[2])
        json.loads(row[3])
    records = [json.loads(row) for row in run(*common, '--lines-json', keys).splitlines()]
    assert len(records) == 2 and list(records[0]) == keys.split(',')
    assert len(run(*common, '--lines', 'cpu.user,memory.percent').splitlines()) == 4
    for flag in ('--lines', '--lines-csv', '--lines-json'):
        with sp.Popen([exe, *base, flag, 'cpu.user'], stdout=sp.PIPE) as proc:
            proc.stdout.close()
            assert proc.wait(timeout=6) == 0
    print('CSV, JSON and text: two beats each; three closed pipes')
    fetched = run(*base, '--fetch')
    assert '\x1b' not in fetched and 'Memory' in fetched and 'Programs' in fetched
    fetch_tty(config, True)
    fetch_tty(config, False)
    template = tmp / 'summary'
    template.write_text('{host}|{cpu.percent}|{memory.used}|{fs./.percent}')
    vals = run(*base, '--fetch', '--template', template).strip().split('|')
    assert len(vals) == 4 and vals[0] and int(vals[2]) > 0
    template.write_text('{cpu.invalid}')
    assert 'cpu.invalid' in run(*base, '--fetch', '--template', template, status=2)
    print('fetch, NO_COLOR, templates')
    once = run(*base, '--disable', 'network,memory,processlist')
    assert once.count('hemovane') == 1 and 'network' not in once and 'pid   cpu%' not in once and '\nmem ' not in once
    report = run(*base, '--self-test')
    private = [socket.gethostname(), getpass.getuser()]
    if shutil.which('ip'):
        for iface in json.loads(sp.check_output(['ip', '-j', 'addr'])):
            private.extend(a['local'] for a in iface['addr_info'])
    assert report.startswith('# hemovane') and '| cpu |' in report
    assert not any(item in report for item in private if item)
    print('one report; self-test checked against', len(private), 'private values')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as folder:
        checks(Path(folder))
