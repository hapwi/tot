# Tot host performance with Blood already included

The baseline is Blood commit `53389c653847621f91122c215c7d3e538ebd6731`. Both sides ran on the same Ryzen 9 5900X Linux x64 host with Node 26.15.1. [Recorded samples and output digests](host-operations.json) include both sides. Timings are milliseconds. Lower is better.

| Operation | Before | After |
|---|---:|---:|
| Compiled host listening, first launch (one observation) | 265.55 | 266.64 |
| Compiled host listening, repeat launches | 259.93 | 208.33 |
| First 50-message HTTP response on repeat launches | 8.17 | 8.66 |
| First catalog HTTP response on repeat launches | 5.80 | 6.25 |
| Task summary for 1,200 tasks and 3,600 wakes | 232.93 | 100.78 |
| Check one task among 3,600 wakes | 1.382 | 0.043 |
| Same check with no wakes | 0.024 | 0.032 |
| Git targets for 12 worker checkouts | 150.54 | 98.20 |
| Build a project brief | 7.28 | 1.47 |
| List 50 active workers | 1.108 | 0.122 |
| Repeated 150-message page including serialization | 1.147 | 0.049 |
| Find a prepared worker brief by message | 0.684 | 0.048 |
| Find sending work | 0.369 | 0.013 |
| Find work by run | 0.380 | 0.010 |

## Interpretation

- The compiled host reuses Node's compilation cache in the host data directory on subsequent launches. The first launch was essentially unchanged. The two first HTTP requests were slightly slower in this sample. Host listening excludes the native window, backend connection and provider startup.
- Dispatch, worker preparation and recovery timings cover specific local reads. The benchmark uses 6,000 work rows, 1,000 prepared briefs and 50 projects. SQLite maintains additional indexes on writes and builds them once when opening an existing database. These timings do not include that migration or imply equivalent gains for a full send or worker launch.
- Task summaries use one read transaction and group contributions by recipient. Both sides open separate copies of the same fixture so a new index cannot speed up the baseline. The project brief stops evaluating goals after the six it returns. Provider context and token usage were not changed.
- Concurrent workspace checks share a pending Git worktree list. The test uses real Git worktrees and a local stub for thread metadata. It compares ordered targets, branches, scope and thread IDs, excluding volatile timestamps and temporary paths.
- The latest chat page is reused only at the same store revision and page size. The native worker view borrows rows during preliminary passes and skips copying step IDs for collapsed groups. Opening and expanding details was tested at 360 and 1,420 pixels. Frame rate, idle CPU, memory, network time and inference latency were not measured.

## Reproduce

From the performance PR checkout with locked dependencies installed, use an isolated copy of the Blood base. The fixture scripts use disposable stores, local loopback and generated repositories.

```sh
base=$(mktemp -d)
git archive 53389c653847621f91122c215c7d3e538ebd6731 | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
scripts/tot bench-cold "$base_host_bundle" "$candidate_host_bundle"
node scripts/benchmark-host-operations.mjs "$base" .
node scripts/benchmark-task-history.ts "$base" .
```

The current host benchmark takes staged Blood host directories for both sides. The figures above describe the historical checkout comparison. Host trials alternate launch order with independent data directories. Side 0 is Blood. Trial 0 is shown separately, then seven launches per side report medians. All returned the same 49,111-byte history page. Operation timings use 11 alternating pairs after two warmups. Task history uses seven pairs after two warmups. Each script verifies that the compared results match by SHA-256. The Git fixture requires permission to create worktrees in its temporary repository.
