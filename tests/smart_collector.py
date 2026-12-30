"""Run the packaged unit's command with a fixture-only smartctl and directory."""
import json
import os
import pathlib
import shlex
import subprocess
import sys
import tempfile


root = pathlib.Path(sys.argv[1]).resolve()
unit = (root / "contrib/hemovane-smart.service").read_text().splitlines()
argv = shlex.split(next(line.split("=", 1)[1] for line in unit if line.startswith("ExecStart=")))
assert argv == ["/usr/local/bin/hemovane", "--collect-smart"]
assert "RuntimeDirectory=hemovane/smart" in unit and "RuntimeDirectoryPreserve=yes" in unit
exe = [str(root / pathlib.Path(argv[0]).name), *argv[1:]]
fixture = r'''
import os, sys
from pathlib import Path
args = sys.argv[1:]
with open(os.environ["SMART_TEST_LOG"], "a") as out:
    print(" ".join(args), file=out)
phase = os.environ["SMART_TEST_PHASE"]
if args == ["--scan"]:
    print("/dev/sda -d scsi # ATA\n/dev/master/nvme0 -d nvme\n/dev/sleep -d sat\n/dev/junk -d sat")
    print("/dev/../escape -d sat\n/dev/option -d --scan\n/etc/passwd -d sat\n/dev/spare -x sat")
    sys.exit(1 if phase == "scan-fail" else 0)
assert args[:4] == ["--json", "-n", "standby", "-a"]
if args[4:] == ["/dev/sda"]:
    if phase == "first":
        print(r'{"serial\u005fnumber":"PRIVATE\"SERIAL","model_name":"Sample ATA","wwn":{"value":"PRIVATE-WWN"},"smart_status":{"passed":false,"serial_number":"PRIVATE-NESTED"},"smartctl":{"argv":["PRIVATE-ARG"],"messages":[{"string":"PRIVATE-TEXT"}]},"temperature":{"current":39},"power_on_time":{"hours":123},"ata_smart_attributes":{"table":[{"id":5,"raw":{"value":8,"string":"PRIVATE-RAW"}},{"id":197,"raw":{"value":0}}]}}')
        sys.exit(8)
    # Even a purported status object cannot override the low-power/refused-open exit bit.
    print('{"smart_status":{"passed":true}}')
    sys.exit(2)
if args[4:] == ["-d", "nvme", "/dev/master/nvme0"]:
    if phase == "first":
        print('{"model_family":"Sample flash","smart_status":{"passed":true},"nvme_smart_health_information_log":{"temperature":45,"power_on_hours":97,"media_errors":89}}')
    else:
        print('{"smart_status":{"passed":false}} trailing bytes')
    sys.exit(0)
if args[4:] == ["-d", "sat", "/dev/sleep"]:
    print('{"smartctl":{"messages":[{"string":"Device is in STANDBY mode"}]},"serial_number":"PRIVATE"}')
    sys.exit(2)
if args[4:] == ["-d", "sat", "/dev/junk"]:
    print('{"fake":{"smart_status":{"passed":false}},"serial_number":"PRIVATE"}')
    sys.exit(0)
raise AssertionError(args)
'''

with tempfile.TemporaryDirectory(prefix="smart-fixture-") as td:
    path = pathlib.Path(td)
    bin_path = path / "bin"
    bin_path.mkdir()
    fake = bin_path / "smartctl"
    fake.write_text(f"#!{sys.executable}\n" + fixture.lstrip())
    fake.chmod(0o700)
    reports = path / "runtime"
    reports.mkdir()
    log = path / "calls"
    outside = path / "protected"
    outside.write_text("unchanged")
    (reports / "sda.json").symlink_to(outside)

    def run(phase, expected=0):
        # No fallback PATH: the executable cannot find real smartctl.
        env = {"PATH": str(bin_path), "RUNTIME_DIRECTORY": str(reports),
               "SMART_TEST_LOG": str(log), "SMART_TEST_PHASE": phase}
        result = subprocess.run(exe, env=env, capture_output=True, timeout=20)
        assert result.returncode == expected, result
        assert b"PRIVATE" not in result.stdout + result.stderr

    run("first")
    assert log.read_text().splitlines() == ["--scan", "--json -n standby -a /dev/sda",
        "--json -n standby -a -d nvme /dev/master/nvme0", "--json -n standby -a -d sat /dev/sleep",
        "--json -n standby -a -d sat /dev/junk"]
    assert outside.read_text() == "unchanged" and not (reports / "sda.json").is_symlink()
    data = {p.name: p.read_bytes() for p in reports.iterdir()}
    assert set(data) == {"sda.json", "nvme0.json"}
    assert json.loads(data["sda.json"]) == {
        "model_name": "Sample ATA", "smart_status": {"passed": False}, "temperature": {"current": 39},
        "power_on_time": {"hours": 123}, "ata_smart_attributes": {"table": [
            {"id": 5, "raw": {"value": 8}}, {"id": 197, "raw": {"value": 0}}]}}
    assert json.loads(data["nvme0.json"]) == {"model_name": "Sample flash", "smart_status": {"passed": True},
        "temperature": {"current": 45}, "power_on_time": {"hours": 97}}
    assert all(p.stat().st_mode & 0o044 == 0o044 for p in reports.iterdir()), "monitor must read root's reports"
    before = (reports / "sda.json").stat()
    run("standby")
    assert data == {p.name: p.read_bytes() for p in reports.iterdir()}
    after = (reports / "sda.json").stat()
    assert (before.st_ino, before.st_mtime_ns) == (after.st_ino, after.st_mtime_ns)
    log.unlink()
    run("scan-fail", 1)
    assert log.read_text() == "--scan\n"
    assert data == {p.name: p.read_bytes() for p in reports.iterdir()}
    (reports / "sda.json").unlink()
    (reports / "sda.json").mkdir()
    run("first", 1)
    assert (reports / "sda.json").is_dir() and set(p.name for p in reports.iterdir()) == set(data)

print("SMART packaged command: 4 fixture runs passed (publish/privacy, standby/malformed retention, scan refusal, atomic-write refusal)")
