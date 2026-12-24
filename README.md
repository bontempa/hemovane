# vitals

A small system monitor for Linux, written in [Blood](https://github.com/anomalyco/blood). It shows CPU, memory, swap, temperatures, network and disk activity, storage and processes, either live in the terminal, as a one-shot report or as JSON.

```text
vitals  up 3d 4h 12m  load 0.42 0.51 0.48  214 processes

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
blood build vitals.main -o ./vitals
./vitals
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

Live keys: `c` CPU, `m` memory, `p` pid, space to pause, `q` to quit. Set `NO_COLOR=1` to turn colour off. When output is not a terminal, vitals prints one report and exits.

## Reading the numbers

- A process at 100% is using one whole core, so a busy threaded process can go higher.
- Storage percentages count only the space ordinary users can reach, as `df` does.
- JSON sizes are bytes and rates are bytes per second.
- `--once` and `--json` measure over one second.

## How it works

| File | Role |
|---|---|
| `parse.blood` | pure parsers for `/proc` text |
| `sample.blood` | reads one snapshot of the machine |
| `report.blood` | turns two snapshots into rates |
| `view.blood` | terminal and JSON output |
| `main.blood` | options and the live screen |
| `native/host.c` | `statvfs`, page size and clock ticks |

## Limits

Linux only, and tested only on x86-64. There is no web interface, remote mode, alerting, container view or GPU support. Blood is pre-alpha, so a newer compiler may need changes here.

## Credits

The idea comes from [Glances](https://github.com/nicolargo/glances), a far more complete monitor by Nicolas Hennion. vitals is an independent program that shares no code with it and is not affiliated with it.

## Licence

MIT
