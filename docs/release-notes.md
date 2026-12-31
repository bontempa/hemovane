# Release notes

## v0.4.2

The host snapshot reader now parses each field once. Snapshot expiry, collection frequency and validation rules are unchanged.

## v0.4.1

### Performance

- Server history rings cache each point's rendered JSON fragment and splice it into
  responses, while day rollups refresh the fragment and restored points re-render.
  Export graph rings keep rendering lazily.
- The dashboard chart caches up to two imported series over 3600 rows and reuses
  sampled timestamps during plotting; larger inputs fall back to host imports.
- The embedded shared browser policy packs and unpacks its verified WASM block with
  a bounded LZ4 block decoder, and batches process-text searches through
  `hc_search_batch` with a per-value fallback.
- Process command lines are read on demand only when output reveals or matches
  them; snapshot streaming, exports, fetches and hidden reports skip `/proc/PID/cmdline`.
- Disk I/O parsing skips partition lines before tokenizing, and the snapshot
  sanitizer returns already-clean labels without rebuilding them character by
  character.

## v0.4.0

### Host snapshots for containers

- New opt-in `--snapshot-out FILE` writes one bounded, sanitized host snapshot and
  exits. It summarizes host mounts, processes and Docker/Podman container metadata
  without reading command lines.
- New `--snapshot-in FILE` (or `HEMOVANE_SNAPSHOT_IN`) lets a container show those
  host summaries without mounting host data or the Docker socket. Only mounts,
  processes and container summaries are replaced; other readings stay local.
- Fail-closed input validation: missing, unreadable, symlinked, stale, future-dated,
  malformed, wrong-version, unknown-key or oversized snapshots mark the affected
  readings unavailable instead of falling back to container-local data. The format is
  bounded to 4 MiB, 30 seconds and documented row limits.
- Snapshot files are atomically published with mode `0600` and never contain command
  lines, environment variables, sockets, credentials or arbitrary file contents.
  See [docs/snapshot.md](snapshot.md) for the format, limits and safety guidance.

### Compiler and runtime

- Requires Blood **0.0.28** (and its pinned dependencies in `package.lock`).
- The dashboard composes monitoring report sections, series, labels, formatting and
  display thresholds in its embedded Blood WASM module; chart history supports zoom
  and pan with accessible time controls. Shared Hemo browser assets are compacted at
  build time without changing the verified `hemocore` snapshot.

### Upgrade notes

- Existing persistent graph stores written with Blood 0.0.25 must be migrated before
  switching binaries; follow [docs/history-upgrade.md](history-upgrade.md).
- Host snapshots are opt-in. Existing container deployments keep reading their
  container-local view unless you add `--snapshot-in` or `HEMOVANE_SNAPSHOT_IN`.
- No new timer, service or publish workflow is installed by this release. Run the
  host exporter on your own schedule if you use snapshots; the file expires after
  30 seconds.
