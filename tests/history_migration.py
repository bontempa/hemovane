"""Exercise the actual readers on a freshly generated, compacted legacy store.

Usage: history_migration.py OLD_FIXTURE OLD_TRANSFER NEW_FIXTURE NEW_TRANSFER
Each executable is built with its matching Blood/KV pair (see docs/history-upgrade.md).
"""
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

START, COUNT = 1800000000, 34559  # Two days minus one sample: a partial final minute.
END = START + (COUNT - 1) * 5


def transfer(exe, mode, path, data=None, good=True):
    p = subprocess.run([exe, mode, path], input=data, capture_output=True, timeout=30)
    if good:
        assert p.returncode == 0 and not p.stderr, (p.returncode, p.stderr)
    else:
        assert p.returncode == 1 and not p.stdout, (p.returncode, p.stderr)
    return p.stdout


def fixture(exe, store, start, count=0, compact=False, metrics=False):
    env = dict(os.environ, GRAPH_DIR=str(store), GRAPH_START=str(start), GRAPH_COUNT=str(count),
               GRAPH_COMPACT='yes' if compact else 'no', GRAPH_METRICS='yes' if metrics else 'no',
               GRAPH_PAUSE='no')
    p = subprocess.run([exe], env=env, check=True, capture_output=True, timeout=90)
    assert not p.stderr, p.stderr
    if metrics:
        return p.stdout
    hour, day, _ = p.stdout.splitlines()
    return tuple(json.loads(x)['points'] for x in (hour, day))


def verify(old_fixture, old_transfer, new_fixture, new_transfer, root):
    source = root / 'old'
    source.mkdir(mode=0o700)
    expected = fixture(old_fixture, source, START, COUNT, compact=True)
    assert [len(x) for x in expected] == [720, 1440]
    assert any(source.glob('*.sst')), 'the legacy data must not be WAL-only'
    original = {f.name: f.read_bytes() for f in source.iterdir()}

    legacy = shutil.copytree(source, root / 'old-copy')
    assert fixture(old_fixture, legacy, END) == expected
    snapshot = transfer(old_transfer, 'export', legacy)
    assert snapshot.startswith(b'VaneKV1\n') and len(snapshot) > 400000
    transfer(new_transfer, 'export', shutil.copytree(source, root / 'wrong-reader'), good=False)
    transfer(old_transfer, 'export', root / 'missing', good=False)
    assert not (root / 'missing').exists()

    corrupt = root / 'bad-target'
    for broken in (b'', snapshot[:-1], snapshot + b'x', b'bad' + snapshot[3:]):
        transfer(new_transfer, 'import', corrupt, broken, good=False)
        assert not corrupt.exists(), 'invalid input must not create a destination'
    transfer(new_transfer, 'import', legacy, snapshot, good=False)
    assert transfer(old_transfer, 'export', legacy) == snapshot

    target = root / 'new'
    transfer(new_transfer, 'import', target, snapshot)
    assert target.stat().st_mode & 0o777 == 0o700 and any(target.glob('*.sst'))
    assert transfer(new_transfer, 'export', target) == snapshot
    assert fixture(new_fixture, target, END) == expected
    old_metrics = fixture(old_fixture, legacy, END, metrics=True)
    new_metrics = fixture(new_fixture, target, END, metrics=True)
    assert b'# TYPE hemovane_network_receive_bytes_total counter\n' in old_metrics
    assert b'} 9007199254740993\n' in old_metrics
    assert new_metrics == old_metrics

    # Append a reading of zero to the same partial minute using each reader.
    old_continued = fixture(old_fixture, legacy, END + 5, 1)
    assert fixture(new_fixture, target, END + 5, 1) == old_continued
    assert transfer(new_transfer, 'export', target) == transfer(old_transfer, 'export', legacy)
    average = expected[1][-1]['cpu_percent']
    assert average > 0 and math.isclose(old_continued[1][-1]['cpu_percent'], average * 11 / 12, abs_tol=0.1)
    assert fixture(new_fixture, target, END + 86405) == ([], [])
    assert {f.name: f.read_bytes() for f in source.iterdir()} == original
    print('Compacted KV migration: all 720 hour and 1440 day points, raw records, partial mean, counters, expiry and refusals match.')


if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory() as tmp:
        verify(*(Path(exe).resolve(strict=True) for exe in sys.argv[1:]), Path(tmp))
