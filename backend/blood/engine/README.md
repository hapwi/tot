# Tot’s Blood storage engine

The host uses the `bsqlite` package from Blood v0.0.25 to read and write
one SQLite 3 file, `tot.db`. The same engine reads older two-file
installations during [upgrades](../../../scripts/UPGRADE.md). The handle functions named `c_bs_*` are
ordinary Blood functions in that package. Tot calls them directly. No
SQLite C library, C export shim or database server is part of the host.

## Inputs

Run `scripts/tot deps` from the repository root. The tooling fetches the
revision and package digest in [upstream.lock](upstream.lock) into a
scratch directory, copies only the modules in [sources.sha256](sources.sha256),
applies [bsqlite.patch](bsqlite.patch) and verifies the resulting SHA-256
digests. The generated `src/` directory is ignored. Staging takes its
manifest and local modules from the selected commit, checks each cached
module and copies only matching inputs into the offline build.

Keep Tot-specific helpers in this directory and changes to upstream
modules in the patch. To change the patch, compare a clean copy of the
listed upstream files with the edited tree using a unified diff with
`a/` and `b/` paths relative to `src/`. Refresh the manifest by hashing
the patched files in sorted relative path order. Verify dependency
preparation from an empty cache before committing. See
[Blood-NOTICES.txt](../Blood-NOTICES.txt) for the upstream license.

## Compatibility

The extensions cover the SQL and schemas Tot uses. They include ordered
JSON aggregates, correlated filters, single-step recursive CTEs, expression
indexes, the migration 71 timeline trigger, the migration 72 trigram
index, and ranked full-text recall. They do not implement every SQLite
extension. Keep existing migrations immutable and check new statements
against both the host and execution schemas.

The [host adapter](../database.blood) gives each connection a private
in-memory store for session data. It mirrors transaction boundaries and
savepoints there. Local change counters roll back with pager writes.
HTTP connections share topic counts for recent committed WAL snapshots.
Readers match the publication pinned by their transaction. A gap or a write
from an untracked connection invalidates all topics. Stores without a shared
WAL still use `PRAGMA data_version`.

The first supervised start proves B-tree and freelist ownership. After all
workers exit and the last writer closes cleanly without sidecars, the
[host](../host_admission.blood) saves a one-use `tot.db.clean` receipt
in the private state directory. It binds the installation and environment to
the database file identity, size, change and modification timestamps and
SQLite header. The next start consumes the receipt under the execution
lock before opening a writer. Only a match allows the existing trusted
writer path. A missing or stale receipt falls back to full admission.
This optimization assumes exclusive local ownership. It cannot detect
silent changes to a page that leave the header and file metadata intact.

The pager backs up committed pages, including WAL contents, to a new
private file. [Stopped host updates](../../../docs/app-host-lifecycle.md)
can instead clone the database and WAL under the exclusive host lock.
The host checks the snapshot before starting the replacement.
