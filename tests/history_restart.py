"""Offline Linux process restart + cost test. Run after blood pkg fetch."""
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
START = 1800000000
COUNT = 34560  # two days at the service's five-second interval


def run(work, label, store, start, count):
    output = work / 'output'
    env = dict(os.environ, GRAPH_PAUSE="no", GRAPH_DIR=str(store), GRAPH_COUNT=str(count), GRAPH_START=str(start))
    with output.open('wb') as f, subprocess.Popen(
        ['./fixture'], cwd=work, env=env, stdout=f, stderr=subprocess.PIPE
    ) as p:
        errors = p.stderr.read().decode()
        _, status, usage = os.wait4(p.pid, 0)
        p.returncode = os.waitstatus_to_exitcode(status)
        assert p.returncode == 0, (p.returncode, errors)
    size = sum(x.stat().st_size for x in store.iterdir()) if store else 0
    hour, day, watermark = output.read_text().splitlines()
    rss = int(watermark.split()[1])
    print(label, f'CPU {usage.ru_utime + usage.ru_stime:.3f}s, fixture peak RSS {rss} KiB, store {size} B')
    hour, day = [json.loads(line)['points'] for line in (hour, day)]
    return hour, day, errors


def build_fixture(work):
    for src in ROOT.glob('*.blood'):
        if src.is_file() and not src.name.endswith(('_test.blood', '_tests.blood')):
            shutil.copy(src, work)
    shutil.copy(ROOT / 'package.lock', work)
    shutil.copytree(ROOT / 'native', work / 'native')
    shutil.copytree(ROOT / 'hemocore', work / 'hemocore')
    main = work / 'main.blood'
    main.write_text(main.read_text().replace('pub fn main()', 'priv fn unused_main()'))
    fixture = (ROOT / 'json_tests.blood').read_text().split('test "')[0]
    driver = (ROOT / 'tests/history_fixture.blood.in').read_text()
    (work / 'fixture.blood').write_text(driver + fixture.split('namespace hemovane', 1)[1])
    subprocess.run(['blood', 'pkg', 'fetch', '--offline', '--frozen'], cwd=work, check=True)
    subprocess.run(['blood', 'build', '--release', 'hemovane.main', '-o', './fixture'], cwd=work, check=True)


if len(sys.argv) == 3 and sys.argv[1] == '--build-fixture':
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        build_fixture(work)
        shutil.copy(work / 'fixture', sys.argv[2])
    sys.exit(0)
fixture = None
if len(sys.argv) == 3 and sys.argv[1] == '--run-fixture':
    fixture = Path(sys.argv[2]).resolve(strict=True)
elif len(sys.argv) != 1:
    sys.exit('Usage: history_restart.py [--build-fixture OUTPUT | --run-fixture INPUT]')

with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp)
    if fixture is None:
        build_fixture(work)
    else:
        shutil.copy(fixture, work / 'fixture')
    store = work / 'graphs'
    store.mkdir(mode=0o700)
    baseline = run(work, 'memory', '', START, COUNT)
    saved = run(work, 'persistent', store, START, COUNT)
    assert saved == baseline and not saved[2], saved[2]
    assert [len(x) for x in saved[:2]] == [720, 1440]
    end = START + (COUNT - 1) * 5
    restored = run(work, 'restart', store, end, 0)
    assert restored == saved
    assert run(work, 'expired', store, end + 86400, 0) == ([], [], '')
    (store / 'CURRENT').write_bytes(b'broken')
    hour, day, errors = run(work, 'broken', store, end, 2)
    assert len(hour) == 2 and len(day) == 2 and str(store) not in errors
    event = json.loads(errors)
    assert event['event'] == 'storage' and event['status'] == 503 and event['detail'] == '[redacted]'
    assert (store / 'CURRENT').read_bytes() == b'broken'

    # Simulate a full disk *after* opening a valid WAL. Keep stdout on a
    # pipe so the file-size limit applies to storage, not to the replies.
    def small_files():
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        resource.setrlimit(resource.RLIMIT_FSIZE, (4096, 4096))

    limited = work / 'limited'
    limited.mkdir(mode=0o700)
    env = dict(os.environ, GRAPH_PAUSE='no', GRAPH_DIR=str(limited), GRAPH_COUNT='100', GRAPH_START=str(START))
    result = subprocess.run(['./fixture'], env=env, cwd=work, preexec_fn=small_files,
                            capture_output=True, text=True, timeout=30, check=True)
    assert json.loads(result.stderr)['event'] == 'storage'
    assert len(json.loads(result.stdout.splitlines()[0])['points']) == 100
    prefix, _, errors = run(work, 'write failure recovery', limited, START + 500, 0)
    assert not errors and 0 < len(prefix) < 100

    crashed = work / 'crashed'
    crashed.mkdir(mode=0o700)
    env.update(GRAPH_DIR=str(crashed), GRAPH_PAUSE='yes', GRAPH_COUNT='15')
    with subprocess.Popen(['./fixture'], cwd=work, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True) as p:
        try:
            assert p.stdout.readline() == 'ready\n'
        finally:
            p.kill()
    rows, minutes, errors = run(work, 'killed writer', crashed, START + 75, 0)
    assert not errors and 13 <= len(rows) <= 15 and len(minutes) == 2
