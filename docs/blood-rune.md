# Blood host and Rune desktop

Tot runs one local host program, `bin/tot-host`. Its Blood source is in
[backend/blood](../backend/blood). The same process handles the API, live
chat, project leads, worker execution, provider access, scheduling, pairing
and updates. A worker can start provider CLIs and project tools on the host.
There is no second chat server to install, update or restart.

The [Rune desktop](../apps/rune) owns the native window, browser, supervisor,
app signature checks and platform-specific replacement. Bun builds the PDF
and Office viewers and runs desktop packaging tools. The optional Go helper
gives Tot its own Tailscale identity. The computer's Tailscale mode works
without it. The [iOS app](../apps/native) has its own build.

## Develop locally

Use Blood 0.0.22, Clang, Rust and the locked Bun dependencies. The first
`scripts/tot deps` fetch prepares the Blood packages, including the
[bsqlite engine](../backend/blood/engine). On Mac and Linux, Blood reads and writes one
SQLite-format database, `tot.db`. Chat, settings, the execution log, projections
and usage cache share it. Independent workers use separate connections.
[Upgrades](../scripts/UPGRADE.md) preserve the source files. Packaging tests
use the independent `sqlite3` command to check the stored data.

```sh
bun install --frozen-lockfile --ignore-scripts
scripts/tot deps
scripts/tot dev
```

Tot Dev has a private profile per checkout. A rebuild leaves the existing
session in place on failure and waits for work to finish before replacing
it. Use `scripts/tot desktop-dev --check` to test startup in a disposable home
without opening a window. For one host and a separate Mac client, see
[Run Tot Dev](development.md#run-tot-dev). The standalone `scripts/tot start`
command is for host work without a desktop. Keep it separate from installed
state. Use a free port and its own `TOT_BLOOD_DEV_DIR`.

## Follow a request

1. The Rune client sends a message to the selected host and subscribes to
   its events. The host records accepted messages before provider dispatch.
   A follow-up can steer an active turn. Queued work keeps its order.
2. Tot handles the main conversation. It locates registered projects by ID
   and workspace, sends work to the corresponding project lead and tracks
   the worker thread and run. The same lead is available from Projects.
3. Blood records provider events, pending decisions, handoffs and worker
   results in `tot.db`. It sends results to the owning conversation and uses
   stored identities to reconcile interruptions. Historical external work
   retains its environment, thread and run identifiers.
4. The desktop reads live events and bounded history. The latest authorized
   state can be reused until the database changes. Document viewers run
   in the native client. Pairing and device access are described in
   [private connections](private-network.md).

See [reply streaming and recovery](blood-streaming.md) for the provider
write boundaries, live delivery rules and the offline comparison.

## Stage a host without activating it

Start with a clean commit and a new, private destination. Staging uses a
source archive of that commit and checks the viewers' provenance. Keep output
outside the checkout, installed app and live data directories.

```sh
bun run build
stage=$(mktemp -d)
scripts/tot stage "$stage/host"
scripts/tot verify-host "$stage/host"
backend/blood/test-packaging.sh service "$stage/host"
```

The package includes the native executable, release manifest, notices,
viewers, local skills and [upgrade instructions](../scripts/UPGRADE.md).
An available pinned Go toolchain adds the private Tailscale helper. The
validator rejects the previous runtime, source trees, unexpected files,
symlinks and mismatched viewer or host digests.

## Verification and installation

- [Host checks and migration fixtures](blood-parity.md) describes the offline
  cases and their limits. Use `scripts/tot eval --list` for agent scenarios.
- [Host measurements](blood-tools.md) separates preparation, cold startup
  and steady-state reads.
- [Desktop installation](desktop-install.md) covers fresh installs.
  [Existing installations](../scripts/UPGRADE.md) require a one-time copy.
- [Host lifecycle](app-host-lifecycle.md) describes updates, idle checks and
  desktop relaunch. Staging alone never selects an installation.
