# Desktop and host lifetime

One desktop owns the local Blood process. A private connection ties that
process to the hosting app. **Quit Tot** ends hosting. Paired devices go
offline until the hosting computer opens Tot again. Quitting a paired client
has no effect on that host.

On Linux, closing the workspace window also quits Tot and its host. To keep
hosting after the window closes, turn on **Keep running in the tray** in
**Settings → General**. The choice is saved on that computer. Tot still quits
when nothing is showing tray icons, because there would be no way to reopen it.
On macOS, closing the window leaves the host running until you quit.

Quitting first checks for active work. If there is some, Tot stays open and
says why. **Quit anyway** stops that work. An update being applied always
finishes first.

Opening Tot reads the selected installation and checks the original
instance and loopback address. Only a verified local Blood service may
start. A previous installation opens [the upgrade flow](../scripts/UPGRADE.md).
The desktop can read old service records to identify the data to copy. It
has no command to start the retired host or its execution server.

## History cleanup

The host automatically removes eligible old tool output and reasoning by
default. To keep those details, turn off **Clean up old tool output** in
**Settings → General → Storage**. This choice applies to everyone using
that host and survives updates.

Automatic cleanup starts at 1 GiB of database pages in use. **Clean up now**
queues the same work even on a smaller database. Both use the same rules.

- Ordinary conversations and project chats qualify after 30 days without
  activity. Workers and delegated threads qualify after two days.
- When a provider compacts its context, large tool results from before that
  point can expire two days later. This applies only to that provider session.
- Messages, answers, files, checkpoints, failed commands and inline results
  stay available. Active work and history needed by a fork stay protected.

The host works in short batches and saves its place across restarts. It reuses
freed space for new turns, so the database file can stay the same size.
Turning cleanup off stops future batches. It cannot restore expired output.

## Work and updates

The desktop downloads the selected platform package and verifies its
identity, provenance and integrity. Blood checks the release transition
and prepares a private copy of the package resources. The current host
continues handling requests during this step.

The supervisor checks for active work both before preparation and when
acquiring exclusive ownership. Running turns, pending decisions, terminals,
queued work and outstanding effects can delay an update. Answer pending
questions from **Review decision** in Updates. Waiting preserves the
selected host. Notification and handoff identities stay in the database.

At the switch, Blood holds the exclusive host lock and checks the stored
instance and execution environment. For an existing single database, it
snapshots the stopped database and its write-ahead log together, using a
copy-on-write clone where supported. Blood reopens the snapshot and checks
the page count, last event sequence and both identities. Imports and
split-database migrations still get a full copy and integrity check.

Rune starts the candidate on the same port. Blood can reuse the prior
database check after a clean shutdown of the same supervised host. It
still checks the file header, schema, host identity and execution environment.
A first start, crash, changed database or pending recovery log requires the
full check. Rune verifies the host identity, version and commit, then
atomically publishes the service description and receipt together. A failed
switch attempts to restart the previously selected Blood service.

Only after the new receipt is durable does Rune remove this update’s
snapshot directory. The prior receipt and any original stores from a
split-database migration are kept separately. If cleanup is interrupted,
the new host stays selected and inactive files may remain.

On a supported relaunch the supervisor offers the new desktop a short
window to adopt the running host. Adoption requires the selected instance,
version, commit and a one-use secret. Without a successful handoff the
supervisor shuts down. On Linux, Tot tries to put the supervisor in a
separate systemd user scope so closing the desktop service leaves the host
available for adoption. If the supervisor must stay in the desktop service,
Tot restarts the host when the app reopens.

See [update channels](desktop-update-channels.md) for Stable and Latest.
A release or a successful build does not change a running installation.
