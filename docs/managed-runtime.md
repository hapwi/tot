# Running a Tot host

## Installed desktop

Choose **Host on this computer** on the machine that should keep your
projects and conversations. Fresh setup needs a working Codex CLI. Open
**Settings → Providers** on the host to check credentials, executables,
models and launch options. If a provider becomes unavailable, an existing
host can still open its saved data.

For older hosts, use [Upgrade this computer](../scripts/UPGRADE.md). Later
updates use the [desktop supervisor](app-host-lifecycle.md). The only local
host command in a new installation is `bin/tot-host`. There is no separate
execution service to provision.

A Mac connected to a Linux host uses the Linux project paths, credentials
and provider tools. Browser windows run on the requesting desktop. See
[private connections](private-network.md) for pairing and Tailscale.

## Local development

From a source checkout, use [the development launcher](../README.md#run-tot-dev).
`scripts/tot desktop-dev --check` runs a disposable startup check.
`scripts/tot chat status` reports the selected development host's chat state.
Keep test profiles, build outputs and runtime paths separate.

## Existing project work

Tot owns its project registry, configuration and execution. Import project
registrations through supported connections. Keep existing external work tied
to its original environment, thread and run. A new local worker gets its own
execution identity. See [project ownership](owned-projects.md) and
[conversation recovery](conversation-recovery.md).

The execution schema keeps its existing migration ledger so Blood can
validate previous installations. The upstream record and MIT license are
retained in `backend/`. The editable host and its offline fixtures live in
`backend/blood/` and `backend/blood-fixtures/`.
