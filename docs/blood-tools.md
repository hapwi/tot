# Optional Blood tools for project workers

Tot checks the host PATH for executable [Blood tools](https://github.com/anomalyco/blood) when building project worker instructions. Make the desired binaries available under their own names on the host PATH before startup. Discovery is cached per process until PATH changes. With none present the instructions are unchanged. The worker chooses the command and can fall back if its shell differs. Tot never aliases binaries, rewrites commands or installs software.

Workers can also use the tools in authorized write workflows. The instructions call for checking targets, staging transformations and validating results before replacement. These are instructions to the worker, not an automatic transactional wrapper. Search and discovery only select targets. Disk usage can feed reports and never grants cleanup permission. Workspace search already uses a persistent fff-node index with ranked results, pagination and time budgets. A fresh CLI process does not provide that interface. Release checks use awk for validation, CI uses du for runner maintenance and gh --jq is an internal GitHub CLI option. These remain unchanged.

## Local comparison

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

## Reproduce

Run from the PR root with both tool sets on PATH and Python 3. The snapshot excludes build outputs. The script prints full hashes and stops on a mismatch. Disk usage varies with filesystem allocation.

```sh
snapshot=$(mktemp -d)
git archive 2c44ce06e6b5817da3eba5b18a12e8c1a5c800bd | tar -x -C "$snapshot"
git -C "$snapshot" init -q
script="$PWD/scripts/benchmark-blood.py"
(cd "$snapshot" && python3 "$script")
node --test test/worker-shell-tools.test.ts test/worker-progress-projection.test.ts
```

Before this change, both bgrep and bfd appeared as generic commands. The tests cover search labels, empty bgrep results, failures, and worker instructions with missing or partially available tools. The CLI samples do not establish full compatibility. For example, malformed JSON returned status 5 from both jq and bjq but their error messages differed. Use the original tools for exact diagnostics or required command semantics.

## Write workflows

Run `TMPDIR="$HOME" python3 scripts/benchmark-blood-writes.py` on Linux with both tool sets on PATH. The benchmark creates disposable directories and removes them on exit. The measured host used Btrfs under home, umask 022 and the versions above. The script prints the full SHA-256 of each resulting tree. Modes and disk usage can vary by host.

Each run starts from a verified synthetic fixture. The timer includes launching the CLI, collecting targets and performing the writes, including staging and replacement for transforms. Fixture setup, verification and cleanup are outside the timer. This measures warm filesystem operations without forcing durable disk flushes. Each column reports the median of 20 alternating pairs after two warmups. Both runs used the same inputs.

- Search and rename cases use 128 targets among 2,048 files, including spaces and Unicode names. Both sides use identical Python write code with NUL-delimited paths. Only the selection tool changes.
- The disk report writes the tree size to a file. Neither tool deletes anything.
- JSON updates set a boolean on 50,000 JSON Lines objects. Text updates increment a field in 250,000 rows.
- Before and after each operation, the script checks relative paths, file types, permission modes and file contents against the expected tree. The report reference uses GNU du. Other references are independently generated in Python. Hashes exclude timestamps, ownership and extended attributes.
- A separate malformed JSON check requires both filters to exit with status 5 and verifies the original tree after removing staged output. Both filters can produce partial output on failure.

| Workflow | Tools | Run 1 standard ms | Run 1 Blood ms | Run 2 standard ms | Run 2 Blood ms | Run 2 speedup | Tree SHA-256 prefix |
|---|---|---:|---:|---:|---:|---:|---|
| Edit 128 files | rg/bgrep | 41.90 | 37.71 | 40.65 | 35.57 | 1.14x | ddbc3898cc8d54b1 |
| Rename 128 files | fd/bfd | 18.10 | 12.66 | 17.90 | 12.03 | 1.49x | fbe310425dd04ed2 |
| Write size report | du/bdu | 7.43 | 3.48 | 6.78 | 2.92 | 2.32x | 731a665495ba5b5a |
| Update 50k JSON records | jq/bjq | 139.60 | 31.54 | 137.30 | 30.79 | 4.46x | aee4d3417e16e7b7 |
| Rewrite 250k rows | awk/bawk | 90.84 | 50.64 | 86.98 | 46.09 | 1.89x | f5d0d44dd0bc307b |
