# Workbench performance on a 15-project fixture

The slowest successful paths in this survey were Project Workbench → Changelog and `GET /api/workbench/changed-projects`. This is a fixture ranking, not a claim about every Tot surface, host, or workload.

## Survey

Baseline `9aaa5f13043a13ab34bef745c764244dc52e77e0`. The fixture uses 15 projects (one larger dirty checkout, eight smaller dirty repositories, five clean repositories and one non-Git folder), a generated 520 KB Markdown changelog with fenced code and reference definitions at the end of the document, a 2,600-line source file, and synthetic chat, memory, and routine history. A temporary local Tot process and SQLite store serve a Vite production build. The only backend peer is a loopback T3 stub.

The survey covers 33 GET variants and 13 Chromium interactions across Main, Settings, the project inventory, and Workbench. Of these, 30 GET variants returned useful successful samples. Excluded were Projects and Workbench Targets (HTTP 400 with the stub), and an expired state delta (410). Seven warm reads and one first read per GET variant put project inventory first at 200.29 ms warm median, versus 35.81 ms for the next successful endpoint (file diff). Five trials per browser interaction put Changelog first at 1,432.66 ms versus 336.77 ms for Main's initial load. These mixed page interactions rank candidates but are not the controlled comparison.

## Controlled comparison

Run both revisions with the same Node 26.14.0, Git 2.56.1 and headless Chromium 158.0.8127.107. Build each with `npm run build` in a development checkout. Run the fixture with an isolated data directory, a fresh browser profile, and dynamically assigned local ports. Do not point the fixture at a running Tot or T3 installation.

- **Inventory.** Time GET through complete response body. Cold is the first request after server readiness in a new process, not a cold OS disk cache or server startup. Warm is repeated GETs after priming. Compare exact response bytes and check immediate edits and reversions.
- **Changelog.** Open the project workbench, then time the Changelog tab click through the ready document and two animation frames. Cold uses a fresh page and cleared browser cache. Warm switches away to Brief and back in the same Workbench. Compare the full rendered document text and link destinations, check the last heading by scrolling, and refresh after changing the working file. These samples are not app-startup or full highlighter-settle metrics.
- **Network.** Loopback isolates local work. A separate browser run adds CDP request latency without a bandwidth cap. No provider, actual remote host, or Tailscale relay is in the target workload.

The retained code avoids an unused Git branch read and increases bounded checkout concurrency. It still uses live Git status and numstat with the original authorization, file filtering, and count limits. Changelog discovery can include the selected file in one request. The tab reuses the complete rendered document only after it verifies the current file contents. Hidden tabs stop polling, and hosts without bundled discovery still use the regular file request.

The prototype index-stat cache and viewport-only Markdown rendering were not kept. The first could infer a stale result, and the second removed off-screen content from the browser's find, selection, and accessibility surface. The final comparison uses neither.

## Results

Times are milliseconds. Cells show p50 / p95 [minimum–maximum]. The loopback comparison alternated baseline and candidate in five pairs, with one cold and three warm observations per side in each pair. The limited cold p95 is the observed maximum.

| Loopback path | Samples per side | Before | After | p50 speedup |
| --- | ---: | ---: | ---: | ---: |
| Git inventory, cold | 5 | 224.76 / 231.06 [216.65–231.06] | 171.14 / 186.98 [161.50–186.98] | 1.31× |
| Git inventory, warm | 15 | 184.68 / 199.12 [151.57–199.12] | 121.21 / 138.81 [110.10–138.81] | 1.52× |
| Changelog, cold | 5 | 1,711.55 / 1,815.41 [1,617.15–1,815.41] | 1,708.67 / 1,794.24 [1,648.24–1,794.24] | No clear change |
| Changelog, warm | 15 | 1,531.61 / 1,689.70 [1,367.91–1,689.70] | 679.24 / 1,217.46 [551.47–1,217.46] | 2.25× |

The paired trials agreed on the exact inventory response digest (`24e0417ee343775a`, nine changed projects and one non-Git folder) and the rendered Markdown text/link digest (`b30e3c648974f2b9`). The immediate Git edit and revert, final Changelog heading and live file refresh all passed. There were no failed target responses or uncaught browser exceptions in those trials. The main bottlenecks left are live Git subprocesses across the projects and browser rendering of the complete document. The result does not reach 100×.

With 100 ms of simulated request latency, the baseline issued two sequential requests at roughly 100 ms each. The candidate issued one. Three alternating pairs measured the impact on the complete browser interaction:

| Changelog with request latency | Samples per side | Before | After | p50 speedup |
| --- | ---: | ---: | ---: | ---: |
| Cold | 3 | 1,868.65 / 1,880.13 [1,798.28–1,880.13] | 1,786.08 / 1,946.87 [1,758.21–1,946.87] | 1.05× |
| Warm | 6 | 1,496.18 / 1,562.95 [1,420.24–1,562.95] | 908.50 / 1,111.47 [697.30–1,111.47] | 1.65× |

Separate profiles were excluded from the timing table. On the final cold Changelog profile, Micromark's edit-map consumption alone took 139 ms of sampled self time. Parsing, garbage collection, and browser work remained even after the serial file request was removed. The Git probe on one dirty fixture repo spent about 6 ms on status and 7 ms on numstat. Those commands still run for each repo, so the total remains sensitive to process startup, repository size, and host concurrency.
