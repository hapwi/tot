# Desktop and host lifetime

One desktop owns the local Blood process. A private connection ties that
process to the hosting app. Closing the workspace window leaves the host
available while the app stays open. **Quit Tot** ends hosting. Paired
computers go offline until the hosting computer opens Tot again. Quitting a
paired client has no effect on that host.

Opening Tot reads the selected installation and checks the original
instance and loopback address. Only a verified local Blood service may
start. A previous installation opens [the upgrade flow](../scripts/UPGRADE.md).
The desktop can read old service records to identify the data to copy. It
has no command to start the retired host or its execution server.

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

At the switch, Blood checks the stored instance and execution environment,
takes a temporary SQLite snapshot of each store and produces the new
service configuration. Rune starts the candidate on the same port and
verifies its identity, version and commit. It then atomically publishes the
service description and receipt together. A failed switch attempts to
restart the previously selected Blood service.

Only after the new receipt is durable does Rune remove this update’s
snapshot directory. The prior receipt and any original stores from a
split-database migration are kept separately. If cleanup is interrupted,
the new host stays selected and inactive files may remain.

On a supported relaunch the supervisor offers the new desktop a short
window to adopt the running host. Adoption requires the selected instance,
version, commit and a one-use secret. Without a successful handoff the
supervisor shuts down. Machines that tie the process group to the desktop
service can use a normal restart.

See [update channels](desktop-update-channels.md) for Stable and Latest.
A release or a successful build does not change a running installation.
