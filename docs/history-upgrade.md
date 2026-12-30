# Upgrade persistent graph history from Blood 0.0.25

The new KV reader cannot open compacted stores written by Blood 0.0.25. If you use `--history-dir`, migrate into a separate directory. Do not open the original with the new reader, remove its files, or change the configured path to an empty directory. If configured history cannot be opened, the server now refuses to start rather than showing an empty history.

1. Build `history-transfer-old` with Blood 0.0.25 from the previous HemoVane sources and lockfile. Copy only `history_transfer.blood` and `history_transfer_main.blood` from the upgraded sources into that old build checkout. After `blood pkg fetch`, run `blood build hemovane_history_transfer.main --release -o history-transfer-old`.
2. In the upgraded checkout, use Blood 0.0.28, run `blood pkg fetch`, then `blood build hemovane_history_transfer.main --release -o history-transfer-new`.
3. Stop the old writer and keep its original graph directory intact for rollback. Make a complete copy in a private directory under trusted parents. Only export from the copy; the old reader can write recovery metadata while opening it. Run the commands below as the service user, using actual paths. `graphs-new` must not exist.

   ```sh
   set -e
   umask 077
   ./history-transfer-old export graphs-copy > graphs.snapshot
   ./history-transfer-new import graphs-new < graphs.snapshot
   ./history-transfer-new export graphs-new > graphs.check
   cmp graphs.snapshot graphs.check
   ```

4. Do not switch if any step fails or expected history is missing. A failed import may leave a partial destination; do not use it or retry over it. After a successful comparison, point `--history-dir` at the new directory, keep the other settings (including skip policy), and confirm the hour/day charts show pre-upgrade timestamps still inside their retention windows. Keep the original code and graph directory together for rollback. The private temporary snapshots can be deleted after verification.

The transfer preserves graph samples and partial-minute aggregates; it does not add persistence for process identities, activity peaks or per-device traces. Prometheus counters come from the current report, not from KV.

## Synthetic compatibility check

In the old build checkout also copy `tests/history_fixture.blood.in` and `tests/history_restart.py` from the upgrade. Run `python3 tests/history_restart.py --build-fixture /absolute/path/fixture-old` using Blood 0.0.25. Build `fixture-new` the same way with Blood 0.0.28 in the upgraded checkout. Then run `python3 tests/history_migration.py /path/fixture-old /path/history-transfer-old /path/fixture-new /path/history-transfer-new` on Linux. It creates and compacts its own fixture; it never takes a real graph directory as an argument.
