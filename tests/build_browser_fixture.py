"""Compile the browser's native HTTP fixture without linking a sampler entry."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('executable', type=Path)
args = parser.parse_args()
output = args.executable.resolve()
with tempfile.TemporaryDirectory(prefix='vane-browser-') as directory:
    work = Path(directory)
    for src in root.glob('*.blood'):
        if src.is_file() and not src.name.endswith(('_test.blood', '_tests.blood')):
            shutil.copy(src, work)
    shutil.copy(root / 'package.lock', work)
    for leaf in ('native', 'hemocore'):
        shutil.copytree(root / leaf, work / leaf)
    main = work / 'main.blood'
    original = main.read_text()
    entry = 'pub fn main()'
    if original.count(entry) != 1:
        raise SystemExit('unexpected production entry definition')
    main.write_text(original.replace(entry, 'priv fn unused_main()'))
    fixture = (root / 'json_tests.blood').read_text().split('test "', 1)[0]
    driver = (root / 'tests' / 'browser_fixture.blood.in').read_text()
    (work / 'browser_fixture.blood').write_text(driver + fixture.split('namespace hemovane', 1)[1])
    subprocess.run(['blood', 'pkg', 'fetch', '--offline', '--frozen'], cwd=work, check=True)
    subprocess.run(['blood', 'build', 'hemovane.main', '--release', '-o', str(output)], cwd=work, check=True)
