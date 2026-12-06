# Hosting belongs to the Tot app

The hosting desktop owns Tot's local intake and bundled Orchestrator V2 engine. On Linux, startup begins checking or starting the selected instance while the window is created. The workspace still waits for the exact host identity before connecting.

Closing the hosting window leaves intake, workers, routines, and the updater running. On Linux, opening Tot again restores the same hosting session, even without a tray icon. Use **Quit Tot** or the Quit shortcut to stop hosting. If Tot is working, waiting on a decision, or applying an update, interactive Quit keeps the app open. It does not approve, stop, or replay work on your behalf.

Hosting requires the app to be running on the designated computer. Quit takes all paired desktop, web, and phone clients offline until the same host reopens. A connecting client never starts or stops the host. This model does not start Tot at login, wake a sleeping computer, or promise unattended operation after Quit. Work that needs a desktop browser may still need an open window.

Routines stay saved across a stop. A fixed-time routine records a miss after its ten-minute grace period unless it is configured to catch up once. Incoming webhooks cannot reach an offline host. Other event sources can recover only what their existing delivery and catch-up paths support.

Rune's host supervisor runs the same app binary without a window. A private pipe ties it to the hosting app. When the app quits or crashes, the supervisor finishes any accepted install, stops intake, then stops the bundled engine before releasing the service socket. The service processes have their own fallback pipes in case their supervisor crashes. A failed service can restart while the host app owns it. A second local app cannot take over the live supervisor.

Startup uses the installed instance and performs no version selection or migration. If an older installation still uses systemd or launchd, open **Set up this computer** to move it under the app. This uses the verified installer and its refusal and rollback rules. Startup and Quit do not stop or change legacy system service units. Only setup and the coordinated updater install a different bundle.

Tot builds its editable `backend/` source into the app. A separate T3 Code installation is not required for new project work. Upstream MIT attribution and source lineage remain in `backend/LICENSE` and `backend/UPSTREAM.json`. Retained external execution references keep their original identity and are not moved or stopped by this lifetime.

## How T3 compares

The read-only T3 Tot Checker revision `57685580655809ce1c67c8cf0ae8350fede3188d` confirms that explicit desktop Quit stops the bundled backend. `apps/desktop/src/app/DesktopLifecycle.ts` requests scoped shutdown, and `apps/desktop/src/backend/DesktopBackendPool.ts` attaches backend stop finalizers to that scope. Closing the last window calls Quit on Linux but not on macOS. T3 also has platform crash cleanup and recovery, separate from normal Quit. Its `DesktopUpdates.ts` stops the desktop's backend instances and SSH tunnels before handing off replacement. The server's independent `service install` command is a different mode and can outlive the desktop. Tot follows the desktop ownership model on both platforms but deliberately keeps the Linux host running when you close its window.

## Work and updates

The hosting desktop exposes one update action for the app and backend. Controllers request that exact release on the hosting computer; the saved request survives replacement and completes only when both versions and the instance match. Settings exposes the backend's automatic thread-continuation policy. New setup preserves the native default, while an existing false setting and project overrides are retained. Changing this setting requires full control of the selected host.

The coordinated host installer stops intake, checks the final input receipts and active native threads, then seals their exact pause after graceful engine shutdown. Disabled continuation, explicit stops, held work, pending provider decisions and uncertain delivery can refuse preparation. A refusal restores intake. Rune installs the requested bundled host before handing off app replacement. The updater checks the exact app and host versions and the host identity. The engine consumes its durable restart effects; Tot adopts native continuation identities instead of launching duplicate jobs.

Linux process fixtures cover service restart, an abrupt desktop exit during install, supervisor failure, normal shutdown and relaunch, and two clients reaching the same host. They do not establish installed Mac or Linux updater acceptance, provider recovery on real accounts, or real-device reconnect. No installed app or service changes when the source is merged.
