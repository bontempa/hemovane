# bloodgauge

A small system monitor for Linux, written in [Blood](https://github.com/anomalyco/blood). It shows CPU, memory, swap, temperatures, network and disk activity, storage and processes, live in the terminal, in a browser, as a one-shot report or as JSON. It also lists running Docker containers.

```text
bloodgauge  up 3d 4h 12m  load 0.42 0.51 0.48  214 processes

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
blood build bloodgauge.main -o ./bloodgauge
./bloodgauge
```

Set `BLOOD_CPU=generic` when building for an older processor than your own.

## Use

| Option | Meaning |
|---|---|
| `--once` | print one report and exit |
| `--json` | print one report as JSON and exit |
| `--interval SECS` | seconds between readings, 1 to 3600 (default 2) |
| `--top N` | process rows to show (default 15) |
| `--sort KEY` | `cpu`, `memory` or `pid` (default `cpu`) |
| `--serve` | run the web page and API |
| `--bind ADDRESS` | address to serve on (default `127.0.0.1`) |
| `--port N` | port to serve on (default 61209) |
| `--mount-prefix P` | put `P` before mount paths on the `/api/5` routes |

Live keys: `c` CPU, `m` memory, `p` pid, space to pause, `q` to quit. Set `NO_COLOR=1` to turn colour off. When output is not a terminal, bloodgauge prints one report and exits.

## Web page and API

`bloodgauge --serve` answers on http://127.0.0.1:61209.

| Path | Answer |
|---|---|
| `/` | the web page |
| `/api/report` | everything, as JSON |
| `/api/5/NAME` | one reading: `version`, `quicklook`, `mem`, `uptime`, `load`, `sensors`, `network`, `fs` or `containers` |
| `/health` | `ok` |

The `/api/5` routes use Glances field names for the values listed, so a simple dashboard can read either program. They are a small subset, not the full Glances API.

The server is read-only but has no password and no encryption. It shows process and container names to anyone who can reach it, so keep it on loopback or a network you trust. Requests whose `Host` is not an IP address, `localhost` or this machine's name are refused.

Container names come from `/var/run/docker.sock`, so bloodgauge must be allowed to open it. That access is equivalent to root. Without it, everything else still works.

## Reading the numbers

- A process at 100% is using one whole core, so a busy threaded process can go higher.
- Storage percentages count only the space ordinary users can reach, as `df` does.
- JSON sizes are bytes and rates are bytes per second.
- `--once` and `--json` measure over one second.
- Container memory includes file cache.

## How it works

| File | Role |
|---|---|
| `parse.blood` | pure parsers for `/proc` text |
| `sample.blood` | reads one snapshot of the machine |
| `containers.blood` | Docker's list and control-group usage |
| `report.blood` | turns two snapshots into rates |
| `view.blood` | terminal and JSON output |
| `serve.blood`, `page.blood`, `net.blood` | web server, page and socket deadlines |
| `main.blood` | options and the live screen |
| `native/host.c` | `statvfs`, page size and clock ticks |

## Limits

Linux only, and tested only on x86-64. There is no remote mode, alerting, history or GPU support, and only Docker containers are listed. Blood is pre-alpha, so a newer compiler may need changes here.

## Credits

The idea comes from [Glances](https://github.com/nicolargo/glances), a far more complete monitor by Nicolas Hennion. bloodgauge is an independent program that shares no code with it and is not affiliated with it.

## Licence

MIT
