<img src="logo.svg" width="96" alt="hemovane logo: a blood drop on a weather vane">

# hemovane

A small system monitor for Linux, written in [Blood](https://github.com/anomalyco/blood). It shows CPU, memory, swap, temperatures, network and disk activity, storage and processes, live in the terminal, in a browser, as a one-shot report or as JSON. It also lists running containers, keeps a day of history and can raise alerts.

```text
hemovane  up 3d 4h 12m  load 0.42 0.51 0.48  214 processes

cpu   ▪▪▪▪▪▪··················   25.0%  4 cores
mem   ▪▪▪▪▪▪▪▪▪▪··············   41.7%  6.7G of 16.0G
cores   31.0  22.4  19.8  26.8

    pid    cpu%     mem  thr  s  name
   1204    18.2  312.4M   24  S  example-server
```

(Example values.)

## Build

You need Blood 0.0.22, Clang 16 or newer, and LLD.

```sh
blood test
blood build hemovane.main -o ./hemovane
./hemovane
```

Set `BLOOD_CPU=generic` when building for an older processor than your own.

## Use

| Option | Meaning |
|---|---|
| `--once` | print one report and exit |
| `--json` | print one report as JSON and exit |
| `--interval SECS` | seconds between readings, 1 to 3600 (default 2) |
| `--top N` | process rows to show (default 15) |
| `--sort KEY` | `cpu`, `memory`, `pid`, `name`, `user`, `time` or `io` (default `cpu`) |
| `--config FILE` | read settings from `FILE` |
| `--export FILE` | append each reading to `FILE`, as CSV when it ends in `.csv`, otherwise as JSON lines |
| `--connect ADDRESS` | watch another hemovane, read only |
| `--serve` | run the web page and API |
| `--bind ADDRESS` | address to serve on (default `127.0.0.1`) |
| `--port N` | port to serve on (default 61209) |
| `--password-file FILE` | ask visitors for the `name:password` in `FILE`, or sign in with it when using `--connect` |
| `--show-commands` | show full command lines to visitors |
| `--mount-prefix P` | put `P` before mount paths on the `/api/5` routes |

On the live screen, `h` lists every key. The main ones are `v` for sections, `/` to filter, arrows and Enter for one process, `[` and `]` to scroll the readings, space to pause and `q` to quit. Set `NO_COLOR=1` to turn colour off. When output is not a terminal, hemovane prints one report and exits.

## What it reads

- **Machine:** CPU by core and by kind of work, load, memory, swap, pressure, interrupts and uptime.
- **Devices:** network links, Wi-Fi signal, connections, disk speed and wait, storage, temperatures, fans, batteries, graphics, RAID and drive health.
- **Processes:** CPU, memory, threads, disk use, priority and time, one by one or grouped by program. On the live screen you can end a process or change its priority.
- **Containers:** Docker and Podman, with CPU, memory, limits, network, disk, ports and health.
- **Checks you add:** folder sizes, ports, web addresses, ping, and whether a program is running.

A reading the machine does not offer is left out. Linux only shows the disk use of other users' processes to root.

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

`hemovane --serve` answers on http://127.0.0.1:61209.

| Path | Answer |
|---|---|
| `/` | the web page |
| `/api/report` | everything, as JSON |
| `/api/history` | the last hour, or the last day with `?span=day` |
| `/api/5/NAME` | one reading with Glances field names, such as `cpu`, `mem`, `fs` or `containers` |
| `/api/5/all` | all of those together |
| `/metrics` | Prometheus text |
| `/health` | `ok`, without a password |

The `/api/5` routes let a simple dashboard read either program. They cover common fields, not the full Glances API. History is kept in memory and starts again when hemovane does.

The server only reads: it cannot end a process or change a setting. Without a password it shows process and container names to anyone who can reach it, so keep it on loopback or a network you trust. Command lines often hold secrets and stay hidden unless you set a password or pass `--show-commands`. The password is sent without encryption, so put a TLS proxy in front on any other network. Requests whose `Host` is not an IP address, `localhost` or this machine's name are refused.

Container names come from the engine's socket, so hemovane must be allowed to open it. For Docker, that access is equivalent to root. Without it, everything else still works.

## Drive health

Drives only answer root, so hemovane reads reports that a small root service leaves in `/run/hemovane/smart`. It needs `smartctl`, from smartmontools:

```sh
sudo install contrib/hemovane-smart /usr/local/bin/
sudo cp contrib/hemovane-smart.service contrib/hemovane-smart.timer /etc/systemd/system/
sudo systemctl enable --now hemovane-smart.timer
```

It checks every 30 minutes, does not wake sleeping drives, and leaves serial numbers out.

## Reading the numbers

- A process at 100% is using one whole core, so a busy threaded process can go higher.
- Storage percentages count only the space ordinary users can reach, as `df` does.
- JSON sizes are bytes and rates are bytes per second.
- `--once` and `--json` measure over one second.
- Container memory leaves out file cache that is not in active use, as `docker stats` does.

## How it works

| Files | Role |
|---|---|
| `sample`, `parse`, `kernel*`, `hardware*`, `procs`, `containers*` | read the machine |
| `model`, `report` | turn two readings into rates |
| `config`, `alerts`, `checks*`, `watcher` | settings, alerts and checks |
| `main`, `live*`, `keys`, `view*` | options and the live screen |
| `serve*`, `net`, `auth`, `api*`, `history`, `export`, `remote`, `json*`, `page` | web server, page and data formats |
| `native.blood`, `native/host.c` | the few system calls Blood does not offer |

It runs as one thread. Nothing that can hang is waited for: visitors, container engines and checks each have their own time limit. `curl`, `ping` and GNU `timeout` are only needed for web checks, ping checks and commands.

`tests/live_pty.py` drives the live screen in a real terminal: `python3 tests/live_pty.py ./hemovane`.

## Limits

Linux only, and tested only on x86-64. AMD and NVIDIA graphics, Wi-Fi, batteries, RAID and Podman are tested with sample data, not on real hardware or a real installation. Blood is pre-alpha, so a newer compiler may need changes here.

## Credits

The idea comes from [Glances](https://github.com/nicolargo/glances), a far more complete monitor by Nicolas Hennion. hemovane is an independent program that shares no code with it and is not affiliated with it.

## Licence

MIT
