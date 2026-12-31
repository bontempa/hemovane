# Host snapshots in a container

By default the container image reads only its own namespace: it mounts no host data
and no container-engine socket. Host snapshots are an explicit opt-in that lets the
same hemovane binary show the **host's** mounts, processes and container summaries
inside a container without mounting the host filesystem or Docker socket.

Two commands are involved, both from the same hemovane version:

```sh
# On the host: write one sanitized snapshot and exit.
umask 077
./hemovane --snapshot-out /run/hemovane/host-snapshot.json

# In the container: read that snapshot instead of local mounts, processes and containers.
./hemovane --serve --bind 0.0.0.0 --port 61209 \
  --snapshot-in /snapshots/host-snapshot.json
```

`HEMOVANE_SNAPSHOT_IN=/snapshots/host-snapshot.json` is equivalent to
`--snapshot-in` for local sampling. An explicitly empty variable does nothing.
The flag wins over the environment variable, and `--snapshot-out` ignores it.

## Producer

`--snapshot-out FILE` is its own output mode and exits after writing once. It cannot
be combined with another output mode, `--snapshot-in` or `--connect`. The path is
limited to 1024 bytes. The file is written atomically with mode `0600`; place it in a
private directory. The exporter uses the normal host collectors:

- mounts from the host mount table;
- processes from `/proc` (or the platform reader), **without reading command lines**;
- containers from Docker or Podman when the host user is allowed to reach the engine.
  Docker socket access is equivalent to root, as noted in the README. If no engine
  list is available, `containers` is `null`.

The host exporter loads no hemovane settings, starts no alerts or exports, installs
no timer and sends nothing over the network. It is a one-shot process that writes
the snapshot file and exits. It always includes all three summaries; `--disable`
choices apply to the consuming view.

The file is valid for **30 seconds**. Run the exporter again on your own schedule
(for example from your own service manager) and keep only the newest file. hemovane
does not install a timer for it.

## Consumer

`--snapshot-in FILE` (or `HEMOVANE_SNAPSHOT_IN`) applies to local sampling in the
normal server, live screen, one-shot, JSON, lines and quiet modes. It replaces only:

- `filesystems` (mounts);
- `processes` (process list, program list and process count);
- `containers` (when that reading is enabled).

Other readings (CPU, memory, network, sensors, etc.) are still collected from the
process's own namespace. Explicit `--disable` choices still win; for example
`--disable containers` leaves the container reading off even when the snapshot has
container rows.

The consumer never opens paths named inside the snapshot. Mount paths are row
labels only. The consumer does not contact Docker or Podman when snapshot input is
set.

## Fail-closed behavior

If the snapshot is missing, unreadable, a symlink or other non-regular file, stale
(older than 30 seconds), future-dated, malformed, wrong kind/version, has unknown
keys, exceeds 4 MiB, or exceeds a row limit, the supplied readings are marked
**unavailable** instead of showing container-local data. The affected reading names
are added to the report's missing list:

- `fs` (unless disabled);
- `processlist`, `programlist` and `processcount` (unless disabled);
- `containers` (unless disabled).

The server and CLI still start; the affected sections show no values. This is a
deliberate fail-closed rule: a missing or broken snapshot must never look like a
healthy container-local host view.

## Wire format

The snapshot is one JSON object with strict keys, types and bounds:

| Key | Value |
|---|---|
| `kind` | exactly `hemovane-host-snapshot` |
| `version` | exactly `1` |
| `created_at` | Unix time in seconds; must not be in the future or more than 30 seconds old |
| `filesystems` | array of `{path, type, first, read_only, total, used, available}`; `path` starts with `/` and is at most 1024 bytes, not opened by the consumer |
| `processes` | array of process summaries with `pid`, `name`, `state`, `ticks`, `threads`, `started`, `rss_pages`, nullable `resident`, `user`, `nice`, `core`, `virtual_memory`, nullable `read_bytes`/`write_bytes`, `kernel_thread`; `pid` is nonzero; no `command` key exists |
| `containers` | `null`, or an array of container summaries with a 64-character lowercase-hex `id`, `name`, `image`, `status`, `engine` (`docker` or `podman`), `ports`, `host_network`, `cpu_usec`, `memory`, `started`, `memory_limit`, `cpu_limit`, `disk_in`, `disk_out`, `net_in`, `net_out`; no `command` key exists |

Row limits are 4,096 filesystems, 8,192 processes and 4,096 containers. Text fields
are capped (mount path 1024 bytes, filesystem type 64, process name 255, state 16,
user 128, image 512, container status 64, ports 1024). Control bytes below 32 and
byte 127 are replaced with spaces on export and rejected on input. Unknown JSON keys
and wrong types are rejected. Text is valid UTF-8.

Invented example:

```json
{
  "kind": "hemovane-host-snapshot",
  "version": 1,
  "created_at": 1700000000,
  "filesystems": [
    {"path": "/srv/data", "type": "ext4", "first": true, "read_only": false,
     "total": 1000, "used": 400, "available": 600}
  ],
  "processes": [
    {"pid": 101, "name": "worker", "state": "S", "ticks": 20, "threads": 1,
     "started": 5, "rss_pages": 3, "resident": 3072, "user": "service",
     "nice": 0, "core": 0, "virtual_memory": 4096, "read_bytes": 10,
     "write_bytes": 20, "kernel_thread": false}
  ],
  "containers": null
}
```

## Safety boundaries

A snapshot is host telemetry, even without command lines. It can reveal mount paths,
user names, process names and PIDs, container names, images and published ports.
Treat the file as private:

- Keep it in a private directory with mode `0600` and share it only with the
  consuming process. The image runs as UID/GID `10001`; if you bind-mount the file
  into the container, arrange read access for that identity without making the file
  world-readable (for example run the exporter as the same UID or use a deliberate
  ownership/group). Mount the file read-only.
- It never contains process or container command lines, environment variables, open
  sockets, credentials, arbitrary file contents or a general filesystem dump.
- It is not signed and is not an audit log. Anyone who can write the snapshot file
  can choose the process, mount and container labels the consumer displays; protect
  the file and its directory as you would any other host status input.
- The wire format is versioned and fail-closed; a newer or older snapshot version is
  rejected rather than guessed at.
- Snapshot input is not a path to reading host files. Only the mount labels, process
  summaries and container summaries in the validated JSON are used.
