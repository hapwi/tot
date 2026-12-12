# Build and QA storage

Measure disk usage on the machine that runs the job. A simulator build on a remote Mac may use a different volume from the Linux checkout that launched it.

```sh
# Run from the job's checkout. List only paths this workflow actually uses.
df -Pk . "${TMPDIR:-/tmp}"
for path in apps/rune/target out/rune apps/native/Evidence out/install; do
  if [ -d "$path" ]; then du -skx "$path"; fi
done
```

The figures show allocated KiB. Check configured output roots and release logs separately on their actual volumes. Report the host, paths, free space, and which paths belong to live jobs, reusable caches, or retained evidence. An old modification time, an ignored directory, or a simulator name does not prove that an output is safe to remove. Keep arbitrary project outputs, existing test data, and installed clients out of automatic cleanup.

## Rune desktop

Use `vp run test:rune --lib FILTER` for targeted Rune tests. It shares Cargo's checkout-local `apps/rune/target` with `vp run desktop:dev`, `vp run desktop` and direct Cargo commands when they use the default target directory. Use the same `CARGO_TARGET_DIR` for compatible development commands if the checkout is short on space. Keep it on the execution host, not in an installed app or a release checkout. Cargo manages its target/profile outputs and locking. Release packaging still uses its own `out/rune` by default.

## iPhone simulator QA

On the Mac, use the checkout you intend to test. Select an existing, dedicated Tot QA simulator that is idle and not in use in the work area. Prefer its exact UDID:

```sh
xcrun simctl list devices available
python3 -B apps/native/Tools/simulator-qa.py --device SIMULATOR_UDID --label keyboard --only-testing TotUITests/ViewportTests
python3 -B apps/native/Tools/simulator-qa.py --report --device SIMULATOR_UDID
```

The runner tests on that simulator. It does not create, clone, erase, delete, or explicitly shut down a device. It disables Xcode's parallel testing and refuses conflicting runs through the runner on the same simulator or build cache. Coordinate other tools that use the same device separately. The runner reuses simulator-only DerivedData and Rust outputs under `~/Library/Caches/dev.tot.native-qa`, keyed by checkout, Xcode installation/version, and host architecture. Keep signed device builds and release outputs separate.

Logs, `.xcresult` bundles, videos, and traces go under a unique `apps/native/Evidence/` directory on each attempt, including failures. They are not removed with per-run scratch. For the separate, explicitly authorized live-host procedure, `verify-ui-host.mjs` now uses this runner. Set `TOT_IOS_QA_PROJECT` to the Mac checkout's `apps/native` directory and supply the simulator UDID and evidence label.

After forced termination or host failure, a QA lease may remain under the cache's `leases/` directory. Use `--report` and the lease's `owner.json` to identify the exact checkout, simulator, and scratch. Confirm the launcher and its children have stopped before releasing that lease or removing its scratch. Never remove leases based on age or remove the simulator to recover a lease. No workflow here prunes historical outputs or enforces a disk quota.

Development and test builds reuse incremental Rust output and omit debug symbols by default. Set `CARGO_PROFILE_DEV_DEBUG=2` for a direct Cargo build with full debug symbols. Only the Xcode build requests a static library.
