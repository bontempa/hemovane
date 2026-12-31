<img src="logo.svg" width="96" alt="hemovane logo: a white drop pointing across a gauge">

# hemovane

[![CI](https://github.com/bontempa/hemovane/actions/workflows/build.yml/badge.svg)](https://github.com/bontempa/hemovane/actions/workflows/build.yml)
[![Version](https://img.shields.io/badge/version-0.4.2-blue)](package.blood)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Monitor processors, memory, temperatures, network, disks, storage, containers and processes on Linux and macOS. View readings in a browser, live in the terminal, or as plain text and JSON. hemovane keeps a day of history, raises alerts and can send readings to 22 other systems. One [Blood](https://github.com/anomalyco/blood) executable, with no separate database or metrics service.

[Hemo Suite](https://github.com/bontempa/hemo-suite) · [Hemodock](https://github.com/bontempa/hemodock) · [Hemofiles](https://github.com/bontempa/hemofiles) · [HemoGate](https://github.com/bontempa/hemogate) · [Hemoscout](https://github.com/bontempa/hemoscout) · [Hemovane](https://github.com/bontempa/hemovane)

[Run hemovane](#use) · [Run with Docker](#run-with-docker) · [Web page and API](#web-page-and-api) · [Host snapshots](#host-snapshots-in-a-container) · [Release notes](docs/release-notes.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/web-light.png">
  <img src="docs/web-dark.png" width="820" alt="The web page with invented data: system status, processor, memory, disk and temperature with small charts, then network, storage, programs and containers">
</picture>

## Build

You need Blood 0.0.28, Clang 16 or newer, LLD, Python 3, and Node.js 18+ with npm.

```sh
blood pkg fetch
npm ci --prefix chart --include=dev --ignore-scripts --no-audit --no-fund
python3 chart/prepare.py out/chart.wasm --embed
blood check
blood lint
blood test
blood build hemovane.main --release -o ./hemovane
./hemovane
```

The chart preparation step uses `wasm-ld` (or `BLOOD_WASM_LD`) and the lockfile-pinned
esbuild to compact the dashboard script. For an offline build with a preinstalled
matching esbuild, set `ESBUILD` to its executable path instead of running `npm ci`.
After fetching the locked Blood packages, `blood pkg fetch --offline --frozen`
verifies they are available for an offline build.
The executable embeds the dashboard and a losslessly packed Blood client. The
browser unpacks the client synchronously; no separate assets are needed at runtime.
Set `BLOOD_CPU=generic` when building for an older processor than your own.

CI builds and tests Linux x86-64, Linux ARM64 and macOS ARM64. Linux x86-64 also runs the history restart test and checks the dashboard in Chromium with synthetic readings.

Every successful build includes a tested archive. Pushing a `vX.Y.Z` tag publishes all three archives and `SHA256SUMS` to [Releases](https://github.com/bontempa/hemovane/releases) after the matrix passes. Compare the SHA-256 digest of your download with `SHA256SUMS`, then extract `hemovane`, `LICENSE` and `hemovane.example.conf` with `tar -xzf <archive>`.

## Run with Docker

Tagged releases publish `ghcr.io/bontempa/hemovane:VERSION` for Linux `amd64` and `arm64`. CI builds each image from the same executable it tests for the native release, then starts the image and checks `/healthz` before publishing.

Set `version` to a published release number without the leading `v`. Start the container and check its health from the host:

```sh
version=0.4.2
docker run -d --name hemovane --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  -p 127.0.0.1:61209:61209 "ghcr.io/bontempa/hemovane:$version"
curl -fsS http://127.0.0.1:61209/healthz
```

Open `http://127.0.0.1:61209` in your browser. The image runs as `10001:10001`, mounts no host data or Docker socket, and keeps history in memory by default. Readings reflect what the container can see. Keep the published port on loopback and keep untrusted containers off its network: the default server does not require a password.

To keep graphs, mount a dedicated volume writable by `10001:10001` at `/state`. Pass the full command after the image name: `--serve --bind 0.0.0.0 --port 61209 --history-dir /state/graphs`.

### Host snapshots in a container

The container still mounts no host data or Docker socket by default. To show host mounts, processes and container summaries inside it, opt in with a snapshot file produced on the host:

```sh
# On the host, as a user allowed to read the container engine if wanted.
umask 077
./hemovane --snapshot-out /run/hemovane/host-snapshot.json
```

Mount that file read-only and point the container at it:

```sh
docker run -d --name hemovane --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  -p 127.0.0.1:61209:61209 \
  -v /run/hemovane/host-snapshot.json:/snapshots/host-snapshot.json:ro \
  "ghcr.io/bontempa/hemovane:$version" \
  --serve --bind 0.0.0.0 --port 61209 --snapshot-in /snapshots/host-snapshot.json
```

`HEMOVANE_SNAPSHOT_IN` sets the same input for local sampling; an explicitly empty variable does nothing, and the flag wins. Only host mounts, processes and containers come from the snapshot; CPU, memory, network and other readings still come from the container. The file is valid for 30 seconds, so regenerate it on your own schedule; hemovane installs no timer. It is written `0600`, so arrange read access for the container's UID `10001` without making it world-readable. If the snapshot is missing, expired, malformed or oversized, those readings are shown unavailable—never replaced by container-local data. Snapshot files exclude command lines, environment variables, sockets and credentials, but still contain host names, paths, users and ports: treat them as private. See [docs/snapshot.md](docs/snapshot.md) for the format, limits and safety rules.

To build the image yourself, use a tested Linux executable for your image architecture, built on Ubuntu 24.04 as in CI. Extract its archive into a clean directory and set `context` to that directory. From the checkout matching the archive's source, record the commit and use only those files as the Docker build context:

```sh
revision=$(git rev-parse HEAD)
printf '%s\n' "$revision" > "$context/SOURCE_REVISION"
docker build --build-arg SOURCE_REVISION="$revision" -f Dockerfile \
  -t hemovane:local "$context"
```

## Use

| Command | What it does |
|---|---|
| `hemovane` | live screen; `h` lists every key |
| `hemovane --serve` | web page and API on http://127.0.0.1:61209 |
| `hemovane --once`, `--json`, `--fetch` | one report as text, as JSON, or as a short summary |
| `hemovane --lines cpu.user,load` | values on every beat, for scripts; also `--lines-json` and `--lines-csv` |
| `hemovane --connect ADDRESS` | watch another machine, read only |
| `hemovane --browse` | choose from the machines in your settings |
| `hemovane --quiet` | run alerts and exports without a screen |
| `hemovane --snapshot-out FILE` | write one sanitized host snapshot and exit |
| `hemovane --snapshot-in FILE` | read opt-in host mount, process and container summaries |

`--help` shows the common options and `--help all` shows every one. `--list` names the readings, which `--disable` and `--enable` switch off and on. `--completion` prints a script for bash, zsh, fish, tcsh or PowerShell.

On the live screen, `v` chooses sections, `/` filters by text or by `/expression/`, arrows and Enter open one process, space pauses and `q` quits. When output is not a terminal, hemovane prints one report and exits.

## What it reads

- **Machine:** processor by core and by kind of work, load, memory, swap, pressure, interrupts and uptime.
- **Devices:** network links, Wi-Fi signal, connections, disk speed and wait, storage, temperatures, fans, batteries, RAID and drive health.
- **Accelerators:** graphics, neural processors and video engines.
- **Processes:** processor, memory, threads, disk use, priority and time, one by one or grouped by program. On the live screen you can end a process or change its priority.
- **Containers and virtual machines:** Docker, Podman, libvirt and Multipass.
- **Checks you add:** folder sizes, ports, web addresses, ping, and whether a program is running.
- **On request:** the public address, where a rented server runs, and other machines that run hemovane.

A reading the machine does not offer is left out, never shown as zero. Linux only shows the disk use of other users' processes to root.

## Settings and alerts

hemovane works without a settings file. To change something, copy `hemovane.example.conf` to `~/.config/hemovane/hemovane.conf` or `/etc/hemovane.conf`. Every setting is explained there with its default.

```ini
[limits]
cpu = 70 85 95
fs./home = 80 90 97

[folder /var/log]

[probe website]
target = https://example.com/
```

The three numbers are careful, warning and critical. Careful only changes a colour. The other two open an alert once the level has lasted 10 seconds, and the alert names the busiest programs at that moment.

An alert can also run a command. None is set by default. Commands run without a shell, and a settings file that contains any must belong to you or root and be writable by nobody else.

## Web page and API

| Path | Answer |
|---|---|
| `/` | the web page |
| `/docs` | a guide to the API, with a button to try each address |
| `/api/report` | everything, as JSON |
| `/api/history` | the last hour, or the last day with `?span=day` |
| `/api/process/PID` | more about one process |
| `/api/5/NAME` | one reading with Glances field names, such as `cpu`, `mem`, `fs` or `containers`; also `/history`, `/limits`, one field or one item |
| `/api/5/dashboard` | `quicklook`, `mem`, `sensors`, `network`, `fs`, `uptime`, `load`, `forecast_days` and `anomalies` |
| `/api/5/all` | all of those together, or packed at `/api/5/all/msgpack` |
| `/metrics` | Prometheus text |
| `/mcp` | read-only tools for AI assistants, with `--mcp` |
| `/health` | `ok`, without a password |

The `/api/5` routes let a dashboard made for Glances read either program. By default history stays in memory. `/metrics` uses Blood's `metrics` registry to expose Prometheus 0.0.4 gauges and counters from the same sample. Totals are absolute, not increments per request; empty label families are omitted.

### Keep graphs across restarts

```sh
install -d -m 700 "$HOME/.local/state/hemovane/graphs"
./hemovane --serve --history-dir "$HOME/.local/state/hemovane/graphs"
```

For an existing service, append `--history-dir` and the absolute directory name to the existing command, keeping all other flags. Use a dedicated local directory controlled by the service user, under trusted parents, for one instance on one machine. Keep it outside the checkout. Restart with the same flags and check `/api/history` and `/api/history?span=day` for pre-restart timestamps. Omit the flag to return to memory only. `--no-history`, `history = no` in `[server]` and quiet mode prevent opening the store; they do not erase it.

If your existing history was written with Blood 0.0.25, follow the [graph history migration guide](docs/history-upgrade.md) before changing binaries.

Blood `kv` keeps at most 3,600 raw second slots and 1,440 minute slots. Restore discards future and expired slots and resumes the current minute's per-field averages. Only numeric summaries and raw v5 detail columns are saved, plus the disabled-source list. Item traces, process peaks, jobs and storage forecasts start fresh. This is a graph cache, not an audit log: the first reading of each minute syncs the WAL and clean shutdown flushes it. A crash can lose recent readings. Expired slots may remain on disk until reuse or reopen; compaction and recovery files take additional space.

A locked, damaged or unwritable store, or a changed disabled-source list, logs a redacted `storage` event with status 503 on stderr and prevents server startup. A write failure after opening the store logs a storage event and leaves sampling in memory. Stop the owner before moving a store aside. To reset intentionally, start with a fresh private directory; do not share or repair a running database. For a Linux offline comparison run `python3 tests/history_restart.py` after fetching dependencies. It builds a disposable fixture with no host sampling or listener and compares two days of synthetic readings with and without persistence.

### Trends and minute peaks

`GET /api/5/dashboard` returns the same JSON values as the seven individual readings from one sample. An unavailable or disabled reading is `null`. The web page uses the existing `/api/report` and `/api/history` requests. Nothing polls the host on demand.

While a chart or the Minute peaks slider has focus, loaded history holds still and the page skips history requests. Move focus away to resume history on the next refresh. Reports still refresh, so the page can tell you when an inspected process disappears. Use **Pause** to stop both automatic requests until you choose **Resume**; this does not stop the server from collecting readings.

* **Storage** estimates days until free space runs out if recent use continues. `forecast_days` uses the mount names in that response (including `--mount-prefix` on v5). The server tracks up to 64 writable mounts, one observation per five minutes or slower, for a day. It needs at least seven samples spanning 30 minutes, three decreases and a falling linear fit (R² ≥ 0.7). Full disks show zero; read-only, flat, recovering or uncertain trends show `null`. Detach, resize or a long gap resets the estimate.
* **Above baseline** notes compare current CPU, memory, disk writes and hottest temperature with at least ten previous minute averages in the last hour. A rise must exceed four standard deviations and reach 25 or 10 percentage points, 10 MiB/s or 8 °C respectively. `anomalies` contains only short labels, never names. These observations do not trigger commands or change alert thresholds.
* Open **Minute peaks** and move the slider to inspect `/api/history`’s `activity` rows. Each minute keeps the largest positive CPU sample (100% per core) and write rate (bytes/s) independently, with observation time, short process name and PID. A dash means no positive reading observed, not necessarily idle: short processes and inaccessible writes can be missed. PIDs can be reused; peaks are not totals. No arguments, usernames or job output are retained here. Use `--no-history` to disable analysis and retention.
* Temperature peaks are separated into samples with and without scheduled checks or active watch groups. Counts are minute maxima. Only checks actually started and still tracked at sampling, or watched processes present in a sample, count. To follow an external scheduled job, add a `[watch backup]` section with `name = backup-worker` and `min = 0` (substitute the process name). No scheduler logs or calendars are read. Overlap alone does not establish cause.

### Who can see it

The server only reads: it cannot end a process or change a setting. Without a password it shows process, user and container names, and the addresses of other machines you list, to anyone who can reach it. Keep it on loopback or a network you trust. Command lines often hold secrets and stay hidden unless you set a password or pass `--show-commands`.

```sh
umask 077
hemovane --hash-password > password
hemovane --serve --password-file password
```

The password travels unencrypted unless you use HTTPS. Name a `certificate` and a `key_file` in the `[server]` section, or put a proxy in front. That section also sets a path prefix, allowed names, sites that may frame the page, and request limits. Behind a proxy, every visitor shares one address, so raise `failed_logins` there. Requests whose `Host` is not an IP address, `localhost` or this machine's name are refused unless you allow it.

Container names come from the engine's socket, so hemovane must be allowed to open it. For Docker, that access is equivalent to root. Without it, everything else still works.

## Sending readings elsewhere

`--export FILE` appends each reading to a CSV or JSON lines file. An `[export NAME]` section sends them to InfluxDB, PostgreSQL, TimescaleDB, ClickHouse, DuckDB, MongoDB, CouchDB, Elasticsearch, Cassandra, OpenTSDB, Graphite, StatsD, Riemann, Kafka, RabbitMQ, MQTT, NATS, ZeroMQ or any HTTP address. See [docs/exports.md](docs/exports.md).

## Health reports by a language model

With an `[ai]` section, the page and the live screen can ask Ollama, OpenAI or Anthropic for a short report on the machine's health. hemovane never asks by itself. It sends usage figures, alert types and the names of the five busiest programs. It does not send the machine's name, addresses, user names, container names or command lines.

## Drive health

Drives only answer root, so hemovane reads reports that a small root service leaves in `/run/hemovane/smart`. It needs `smartctl`, from smartmontools:

```sh
sudo install -m 0755 hemovane /usr/local/bin/hemovane
sudo cp contrib/hemovane-smart.service contrib/hemovane-smart.timer /etc/systemd/system/
sudo systemctl enable --now hemovane-smart.timer
```

The collector checks every 30 minutes without waking standby drives. It keeps the last valid report when a drive is asleep or returns an unreadable report, and publishes only the model and monitored health fields, not the raw `smartctl` output.

## Reading the numbers

- A process at 100% is using one whole core, so a busy threaded process can go higher.
- Storage percentages count only the space ordinary users can reach, as `df` does.
- JSON sizes are bytes and rates are bytes per second.
- `--once` and `--json` measure over one second.
- Container memory leaves out file cache that is not in active use, as `docker stats` does.

## How it works

| Files | Role |
|---|---|
| `sample`, `parse`, `kernel*`, `hardware*`, `procs`, `containers*`, `mac`, `platform_windows` | read the machine |
| `extras`, `vms`, `cloud`, `accelerators`, `public_ip`, `peers*`, `discovery`, `insight*` | optional readings, other machines and health reports |
| `model`, `report` | turn two readings into rates |
| `config`, `alerts`, `checks*`, `watcher`, `errand` | settings, alerts, checks and child processes |
| `main`, `options`, `live*`, `keys`, `view*`, `pattern`, `fetch`, `lines`, `completion` | options and the terminal |
| `serve*`, `auth`, `tls`, `api*`, `mcp`, `docs`, `page`, `history`, `remote`, `json*` | web server, page and data formats |
| `export*` | everything that sends readings elsewhere |
| `native.blood`, `native/*.c` | the system calls Blood does not offer |

It runs as one thread. Nothing that can hang is waited for: visitors, container engines, checks and exports each have their own time limit. Some features use a program you may already have: `curl` for anything over HTTPS, `ping`, GNU `timeout`, `virsh`, `multipass` or `duckdb`. HTTPS on the web server uses OpenSSL 3, loaded only when you turn it on.

The scripts in `tests` drive the program from outside, for example `python3 tests/live_pty.py ./hemovane`.

## Limits

- **Linux** is where it runs every day, tested only on x86-64.
- **macOS** needs Apple silicon and macOS 15. Every change is built and tested there, but it has had far less daily use. It gives no temperatures, fans, RAID, drive health, Wi-Fi or connection counts, and shows some details only for your own processes. `contrib/com.example.hemovane.plist` starts it at login.
- **Windows** has only the beginning of a reader. It does not build there yet.
- AMD and NVIDIA graphics, neural processors, video engines, Wi-Fi, batteries, RAID, Podman and virtual machines are tested with sample data, not on real hardware or a real installation. OpenTSDB is tested against a recording, and health reports against stand-ins for the services.
- Machines are discovered over IPv4 on one network link.
- Blood is pre-alpha, so a newer compiler may need changes here.

## Credits

The idea comes from [Glances](https://github.com/nicolargo/glances) by Nicolas Hennion, which is older, runs on more systems and has far more users behind it. hemovane is an independent program that shares no code with it and is not affiliated with it.

## Licence

MIT
