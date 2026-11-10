# Hosting belongs to the Tot app

The hosting desktop owns Tot's local intake and bundled Orchestrator V2 engine. Opening an installed Host connection starts that instance. Quitting the hosting app stops intake first, then the engine. Closing a connecting client does not stop its remote host. Development services remain explicitly managed development processes.

The desktop owns a private IPC helper for local startup and in-app installation. An unexpected desktop exit disconnects that channel and triggers the same cleanup. If an installation was already accepted, the helper finishes it before stopping; it does not leave an installer that can start an unowned host after cleanup. Quit waits for cleanup and reports a failure instead of claiming shutdown succeeded. Repeated Quit events share the same operation.

The existing platform services are implementation details behind this lifetime, not a separately maintained application. Startup uses the installed instance and performs no version selection or migration. Only setup and the coordinated in-app updater install a different bundle. The updater still verifies the app, backend, instance and conversation before completing. This source change does not alter a currently installed artifact.

Tot builds its editable `backend/` source into the app. A separate T3 Code installation is not required for new project work. Upstream MIT attribution and source lineage remain in `backend/LICENSE` and `backend/UPSTREAM.json`. Retained external execution references keep their original identity and are not moved or stopped by this lifetime.

The read-only reference client's `DesktopLifecycle` waits for backend shutdown before normal Quit, and its update flow tracks running backend instances for recovery. Tot adapts that ownership pattern to its existing packaging and update contracts. It keeps its own persistent main conversation and project-worker task ownership.

The hosting desktop exposes one update action for the app and backend. Controllers request that exact release on the hosting computer; the saved request survives replacement and completes only when both versions and the instance match. Settings exposes the backend's automatic thread-continuation policy. New setup preserves the native default, while an existing false setting and project overrides are retained. Changing this setting requires full control of the selected host.

Before app replacement, the private hosting helper stops intake, checks the final input receipts and active native threads, then seals their exact pause after graceful engine shutdown. Disabled continuation, explicit stops, held work, pending provider decisions and uncertain delivery can refuse preparation. A refusal restores intake. An app-install failure restarts the original host and retains the error for controllers. After successful app replacement, the authorized backend installer runs before normal service recovery can start the old engine. The matching engine consumes its durable restart effects; Tot adopts native continuation identities instead of launching duplicate jobs.

This describes source behavior and targeted checks. Real installed Mac/Linux updates during active provider work still require acceptance through the in-app updater; merging this implementation does not activate or restart an installed app.
