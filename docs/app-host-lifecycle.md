# Hosting belongs to the Tot app

The hosting desktop owns Tot's local intake and bundled Orchestrator V2 engine. On Linux, startup begins checking or starting the selected instance while the window is created. The workspace still waits for the exact host identity before connecting.

Closing the hosting window leaves intake, workers, schedules and the update controller running. On Linux, opening Tot again restores the same hosting session, even without a tray icon. **Quit Tot** in the tray or the Quit shortcut stops intake first, then the bundled engine. A connecting client neither starts nor stops its remote host.

This is background hosting within the current desktop session. It does not start Tot at login or wake a sleeping machine. Work that needs a desktop browser may still require an open window. A fixed-time routine that misses its ten-minute grace period records why it was missed. Ask Tot to run the routine once after downtime if you want it to catch up.

The Rune desktop uses a private socket to supervise the two installed services. Closing a window does not release that socket. Explicit Quit or the updater's app-replacement handoff closes the owned services. When another desktop process or legacy platform service owns the host, the window does not take over its shutdown.

The existing platform services are implementation details behind this lifetime, not a separately maintained application. Startup uses the installed instance and performs no version selection or migration. Only setup and the coordinated in-app updater install a different bundle. The updater still verifies the app, backend, instance and conversation before completing. This source change does not alter a currently installed artifact.

Tot builds its editable `backend/` source into the app. A separate T3 Code installation is not required for new project work. Upstream MIT attribution and source lineage remain in `backend/LICENSE` and `backend/UPSTREAM.json`. Retained external execution references keep their original identity and are not moved or stopped by this lifetime.

T3's desktop stops its bundled backend on Quit. Its separately installed server has a service launcher and a durable update handoff. Tot keeps window close separate from host shutdown without requiring that separate installation.

The hosting desktop exposes one update action for the app and backend. Controllers request that exact release on the hosting computer; the saved request survives replacement and completes only when both versions and the instance match. Settings exposes the backend's automatic thread-continuation policy. New setup preserves the native default, while an existing false setting and project overrides are retained. Changing this setting requires full control of the selected host.

The coordinated host installer stops intake, checks the final input receipts and active native threads, then seals their exact pause after graceful engine shutdown. Disabled continuation, explicit stops, held work, pending provider decisions and uncertain delivery can refuse preparation. A refusal restores intake. Rune installs the requested bundled host before handing off app replacement. The updater checks the exact app and host versions and the host identity. The engine consumes its durable restart effects; Tot adopts native continuation identities instead of launching duplicate jobs.

This describes source behavior and targeted checks. Real installed Mac/Linux updates during active provider work still require acceptance through the in-app updater; merging this implementation does not activate or restart an installed app.
