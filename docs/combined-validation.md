# Combined SMART, report and browser-state validation

## Final join: history, shared core, and compact dashboard

The uncompressed native dashboard body is **118,136 bytes**, 1,864 below the unchanged strict `< 120000` cap. The history-and-shared-core join was 145,498 bytes uncompressed before compaction, and 124,318 after compacting only the app and chart. The remaining reduction comes from minifying the verified shared dashboard script at Vane build time with the same esbuild 0.27.0 pin. The upstream snapshot and checksums did not change, and `/docs` remained 51,295 bytes. The compiled chart WASM is 16,330 bytes; its inline wrapper is 10,080 bytes (13,440 base64 bytes).

Linux x86-64 with Blood 0.0.27: 190/190 native tests, 14/14 compiled chart/history cases, and all Chromium suites passed. The latter cover the offline standalone dashboard with zero HTTP requests, native CSP and malformed embed refusal, rolling history, state and docs, and 32 differential report observations. Chromium recovered byte-identical chart WASM and used the exact upstream shared WASM bytes in both the dashboard and docs. The offline renderer matched the native dashboard body byte for byte. The extracted release's synthetic SMART tests also passed. Hosted CI and non-Linux builds were not run; no deployment or live devices.

## Earlier join: before history and shared-core compaction

Tested native and WASM inputs: tree `9e08069093ebb02e0be74ce784f24ca1b12fc756`, built with Blood 0.0.27 on Linux x86-64 using frozen offline dependencies and `chart/prepare.py --embed`. The follow-up changes only CI and test harnesses; no application or size-limit changes.

- `blood check` and `blood lint` completed. `blood test` selected and ran 190 tests: 189 passed, one failed on the unchanged dashboard size assertion, none skipped or refused. Both native release entries and the native HTTP browser fixture built.
- The combined WASM has 11 host function imports, 12 chart exports, 21 `chart_rp_*` exports, 26 `vs_*` exports, and 5 compiler support exports including memory. All 59 application exports have a matching dashboard JS reference. Parsed the emitted dashboard and docs classic scripts and found no duplicate direct top-level bindings. The dashboard fixture embeds the exact compiled WASM, and the extracted release binary contains those same embedded bytes.
- The compiled-WASM check passes all seven scenarios, including the merged export inventory and interleaved chart, report, and state calls. Chromium passed the chart and native-CSP suites, plus state retry/lock, stale responses, replaced PIDs, focus restoration and restricted docs. Reports matched 16 observations at each of 1440 px and 390 px against the pre-report reference; all seven report host imports ran. CI now also runs the state and standalone report fixture checks; the two-binary differential invocation remains available.
- The extracted Linux package reports `hemovane 0.3.0`. The packaged SMART unit command passed four fixture runs with a fake `smartctl` as the only executable on its PATH: allowlisted publication, standby/malformed retention, scan refusal and atomic-write refusal. The Darwin syscall fixture also passed on Linux; this was not a macOS release test. No live devices or services were used.

| Artifact | Raw bytes | Offline gzip-9 bytes |
| --- | ---: | ---: |
| Dashboard HTTP body | 128,183 | 45,635 |
| Docs HTTP body | 39,725 | 13,418 |
| Chart/report/state WASM | 13,029 | 5,930 |
| WASM base64 as shipped on the dashboard | 17,372 | — |
| Linux x86-64 release executable | 4,166,696 | — |
| Local release-layout tar.gz | 1,988,897 | — |

At that earlier tree, the dashboard was 8,183 bytes above 120,000 and needed to lose at least 8,184 bytes to satisfy the strict `< 120000` assertion. Gzip figures are measurements, not an HTTP delivery change.
