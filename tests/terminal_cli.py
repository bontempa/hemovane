#!/usr/bin/env python3
"""Exercise terminal output without reading the user's settings."""
import csv
import fcntl
import termios
import struct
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
    env['NO_COLOR'] = '1' if no_color else ''
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 80, 0, 0))
    def setup():
        os.setsid()
        fcntl.ioctl(1, termios.TIOCSCTTY, 0)
    try:
        proc = sp.Popen([exe, '--config', config, '--fetch'], stdout=slave, env=env, preexec_fn=setup)
        assert proc.wait(timeout=6) == 0
        data = os.read(master, 8192)
        assert (b'\x1b[' in data) != no_color
        assert b'<--+-|>' in data
    finally:
        os.close(slave)
        os.close(master)


def checks(tmp):
    config = tmp / 'empty.conf'
    config.touch()
    base = ['--config', config]
    short = run('--help')
    assert len(short.splitlines()) <= 45 and '--help all' in short
    assert '--memory-test' in run('--help', 'all')
    for kind in ('tcsh', 'powershell'):
        script = run('--completion', kind)
        for option in ('--disk', '--sort', '--enable', '--disable', '--config', '--completion'):
            assert option in script
    bash_probe = """
    set -e
    complete -p hemovane
    for pair in '--disk operations' '--completion powershell' '--sort core' '--enable npu' '--disable export'; do
        set -- $pair
        COMP_WORDS=(hemovane "$1" "${2:0:2}"); COMP_CWORD=2
        _hemovane
        [[ " ${COMPREPLY[*]} " == *" $2 "* ]]
    done
    COMP_WORDS=(hemovane --template 'tests/terminal_c'); COMP_CWORD=2
    _hemovane
    [[ " ${COMPREPLY[*]} " == *' tests/terminal_cli.py '* ]]
    """
    for shell, probe in [('bash', bash_probe),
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
    sample = json.loads(run(*base, '--lines-json', 'network', '--stop-after', '1'))['network']['data']
    assert sample
    if len(sample) > 1:
        assert 'name an item' in run(*common, '--lines-csv', 'network', status=2)
    device = sample[0]['interface_name']
    data = run(*common, '--lines-csv', f'cpu.user,memory.percent,network.{device},load')
    table = list(csv.reader(io.StringIO(data)))
    assert len(table) == 3 and 'load.min1' in table[0] and 'load.min15' in table[0]
    assert f'network.{device}.bytes_recv' in table[0]
    for row in table[1:]:
        assert len(row) == len(table[0]) and 0 <= float(row[1]) <= 100
        assert row[table[0].index(f'network.{device}.interface_name')] == device
        assert float(row[table[0].index('load.min1')]) >= 0
    assert 'load.min5  ' in run(*common, '--lines', 'load')
    records = [json.loads(row) for row in run(*common, '--lines-json', keys).splitlines()]
    assert len(records) == 2 and list(records[0]) == keys.split(',')
    assert len(run(*common, '--lines', 'cpu.user,memory.percent').splitlines()) == 4
    for flag in ('--lines', '--lines-csv', '--lines-json'):
        with sp.Popen([exe, *base, flag, 'cpu.user'], stdout=sp.PIPE) as proc:
            proc.stdout.close()
            assert proc.wait(timeout=6) == 0
    print('CSV, JSON and text: two beats each; three closed pipes')
    path = tmp / 'out.csv'
    path.write_text('old row\n')
    assert not run(*common, '--quiet', '--export', path, '--export-overwrite')
    assert len(path.read_text().splitlines()) == 3 and 'old row' not in path.read_text()
    assert 'growth' in run(*base, '--memory-test', '--stop-after', '1')
    print('quiet, overwrite, memory test')
    assert 'missing ]' in run(*base, '--filter', '/[/', status=2)
    fetched = run(*base, '--fetch')
    assert '<--+-|>' not in fetched and 'fe80:' not in fetched.lower()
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
