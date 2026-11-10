# Hosting belongs to the Tot app

The hosting desktop owns Tot's local intake and bundled Orchestrator V2 engine. Opening an installed Host connection starts that instance. Quitting the hosting app stops intake first, then the engine. Closing a connecting client does not stop its remote host. Development services remain explicitly managed development processes.

The desktop owns a private IPC helper for local startup and in-app installation. An unexpected desktop exit disconnects that channel and triggers the same cleanup. If an installation was already accepted, the helper finishes it before stopping; it does not leave an installer that can start an unowned host after cleanup. Quit waits for cleanup and reports a failure instead of claiming shutdown succeeded. Repeated Quit events share the same operation.

The existing platform services are implementation details behind this lifetime, not a separately maintained application. Startup uses the installed instance and performs no version selection or migration. Only setup and the coordinated in-app updater install a different bundle. The updater still verifies the app, backend, instance and conversation before completing. This source change does not alter a currently installed artifact.

Tot builds its editable `backend/` source into the app. A separate T3 Code installation is not required for new project work. Upstream MIT attribution and source lineage remain in `backend/LICENSE` and `backend/UPSTREAM.json`. Retained external execution references keep their original identity and are not moved or stopped by this lifetime.

The read-only reference client's `DesktopLifecycle` waits for backend shutdown before normal Quit, and its update flow tracks running backend instances for recovery. Tot adapts that ownership pattern to its existing packaging and update contracts. It keeps its own persistent main conversation and project-worker task ownership.

Further update UX work must expose one Tot release, let controllers request the exact host update, report preparation/restart/reconnection, and resume eligible native work from saved restart effects. Existing stops, approvals, uncertain inputs and explicit continuation opt-outs remain authoritative. The current update policy and UI still need that follow-up; this lifecycle change does not claim it is complete.
