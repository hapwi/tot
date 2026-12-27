# Measuring the Blood host

Run `scripts/tot bench-host /absolute/path/to/tot-host` with a compiled development binary. It creates a temporary home, starts the host on an ephemeral loopback port, checks the native state response, then reports the median and 95th percentile of 101 empty-state transfers. Initial timing includes the first curl launch. Warm timings use curl's per-transfer timer. The benchmark leaves installed hosts and data alone.

## Package preparation

`scripts/tot bench-cold /absolute/path/to/host` measures startup from a staged
bundle. Keep it separate from the time required to prepare a package.

The update preparation comparison used one Linux SSD, identical host assets,
a new private destination for each pass and eight runs per implementation
in alternating order. The baseline was `copy_resources` from `7cde47c5a`. The
new host stages its own resources with `TOT_NATIVE_STAGE`. Both paths copied
the same contents and executable flags. Across 1,283 packaged files, median
preparation fell from 6.40 s to 0.23 s. The earlier copy synced every asset.
Blood copies immutable assets into an unpublished directory and Rune syncs
the executable and activation record separately.

This times resource preparation after the executable has been copied. It
excludes discovery, network transfer, archive extraction, signature checks,
database backups, startup and relaunch. Device speed and data size matter.

## Historical measurements

The remaining tables describe earlier standalone tools in the retired host.
They measure individual operations and are preserved for context.
## Packaged host measurements

Measured on Linux x64 with Node 26.15.1 and the staged baseline binaries. The first three rows compare 30 separate invocations with one invocation of the same tool on the same 30 transcript fixtures. The last two compare the existing reader with the optimized reader on synthetic logs with 64 usage records each. Times are medians of 10 alternating pairs after two warmups, with a warm filesystem cache. Every result matched its SHA-256 across runs. Only bgrep result lines were sorted. Reader hashes include records, unfinished tails, byte offsets, guard hashes and provider state.

| Workload | Before ms | After ms | Speedup | Result SHA-256 prefix |
|---|---:|---:|---:|---|
| bgrep search | 165.62 | 6.38 | 25.96× | 470faaf726992d9d |
| bjq projection | 174.20 | 7.77 | 22.42× | be974a7efda59ffe |
| bawk extraction | 229.65 | 12.17 | 18.87× | d9844a2dc9117693 |
| 64 MiB Codex usage | 67.20 | 55.92 | 1.20× | 0e6e4b4df4a4c87d |
| 64 MiB Claude usage | 56.57 | 27.63 | 2.05× | ffe0084aa933c93f |

The first four-pattern bgrep experiment took 183.63 ms against 66.31 ms for the original Codex reader. Multi-marker formats therefore use Tot’s combined expression to skip complete blocks without relevant records. For a single marker, a first scan of a complete 32–128 MiB file can pass the already-open descriptor to the packaged bgrep beside the bundled Node runtime. This never searches PATH for a program to read private logs. The filter limits concurrency to two children, waits up to five seconds and accepts up to 4 MiB of output before falling back. Failed, changed or incomplete inputs use the native reader. Resume reads retain the existing guard and parser.

Both platform payloads passed checksum and architecture inspection. Executables total 10,701,944 bytes on Linux and 9,084,432 on macOS before signing. Only Linux binaries were run locally. The packaged Linux baseline also passed the 11 read and five write cases below. Its write speedups were 1.16× for edits, 1.35× for renames, 2.36× for reports, 4.33× for JSON and 1.84× for text.

## Initial Linux x86-64 comparison (non-baseline binaries)

Linux x86-64, Ryzen 9 5900X, Tot commit 2c44ce06e6b5817da3eba5b18a12e8c1a5c800bd. Baselines were ripgrep 16.0.0, fd 10.5.2, GNU du 9.12, jq 1.8.2 and GNU awk 5.4.1. Blood releases were bgrep 0.1.7, bfd 0.1.2, bdu 0.1.1, bjq 0.1.1 and bawk 0.1.1. Linux x86-64 release archives were checked against the publisher's SHA256SUMS.txt before extraction.

Each row reports median elapsed milliseconds including process startup and output capture. Two warmup pairs preceded 20 measured pairs in alternating order. Every invocation matched the baseline SHA-256, expected exit status and empty stderr. Only search result lines were sorted to account for traversal order. The fixtures are recorded provider transcripts. Times measure commands, not whole agent turns or indexed UI searches.

| Tools | Workload | Standard ms | Blood ms | Speedup | Output SHA-256 prefix |
|---|---|---:|---:|---:|---|
| rg/bgrep | Rare literal | 11.19 | 7.05 | 1.59x | 589ff7d2b900 |
| rg/bgrep | Common literal | 14.86 | 9.87 | 1.51x | 76442415635e |
| rg/bgrep | Regex | 7.58 | 4.98 | 1.52x | 60c8755b289f |
| rg/bgrep | Absent literal | 10.97 | 7.35 | 1.49x | e3b0c44298fc |
| fd/bfd | TypeScript files | 8.72 | 4.91 | 1.78x | 317399567ce8 |
| fd/bfd | Worker filenames | 9.43 | 4.33 | 2.18x | 60141049c735 |
| du/bdu | Backend size | 7.52 | 3.97 | 1.90x | 431afcd774ce |
| jq/bjq | 149 transcripts | 78.25 | 8.02 | 9.75x | abc5f5b5957e |
| jq/bjq | One transcript | 2.13 | 1.07 | 2.00x | 65225843ea37 |
| awk/bawk | 149 transcripts | 11.66 | 6.34 | 1.84x | 7b6fec33b986 |
| awk/bawk | One README field | 1.67 | 0.95 | 1.76x | cff323c88383 |
