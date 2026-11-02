# Backend installer diagnostics

The desktop app saves failed backend installer output under `installer-diagnostics` in its Electron user-data directory. On Linux this is normally `~/.config/tot-desktop/installer-diagnostics`. Each failed attempt has a separate JSON file containing stdout, stderr, process exit information and the observation time. The directory and files are private to the user. The Node version in this JSON describes the desktop process; stderr includes the installer runtime's version when Node prints it.

The update card shows the installer error message, including coded Node errors and DOM exceptions, with local paths hidden. A Node version footer is not an installer failure reason. Saving diagnostics is best effort and never replaces the original update failure.

An authorized update already supports a guarded pause when the owned backend advertises restart continuation and continuation is enabled globally or for that project. Uncertain input delivery, provider decisions, explicit stops, holds and non-resumable sessions defer that pause. The native backend records restart effects, keeps native queue identities, and uses deterministic continuation message and command identities. Tot adopts the resulting continuation edge rather than dispatching the original request again. A failed installer restores the source runtime and releases the update hold before restarting it.

The diagnostics change does not enable continuation or change any stop or hold. Do not treat a version banner, a passing fixture, or a successful database copy as proof of the cause of a historical installation failure. A live installation test needs separate authorization and safely coordinated active work.


## Update order and reconnect investigation

Source comparison used Tot base `fc6b01b55ae8fa2db403143abf254707d98b653b` and read-only T3 Tot Checker `cbd3e149a130f1d99d2d067c77b9889d64e28755`.

T3 Checker's `apps/web/src/components/sidebar/updateEverything.logic.ts` excludes app-hosted servers from independent server updates. Its desktop replacement updates bundled servers with the app. Separate servers update before the local app. `docs/internals/server-updates.md` distinguishes a listening trial from committed readiness and correlates the update identity and target after reconnect. Failed trials roll back. Restart continuation retains native identities and rechecks user stops and pending decisions.

Tot likewise updates a remote hosting desktop before the requesting client. On the hosting computer, the replacement app contains the next backend bundle. Its saved intent authorizes installation after app relaunch. Independently replacing that backend before obtaining the app bundle would require a different distribution mechanism. The existing installer checks busy work, takes backups, holds intake, rechecks the native boundary, installs the backend, verifies the host version/source and conversation identities, and releases the hold. Failures restore the prior host. This change retains that order and the stop/continuation policy.

The Nov 2, 2026 host journal records the host stopping at 14:13:06 America/Phoenix, stopped at 14:13:09, native backend stopped at 14:13:12, restarted at 14:13:30 and ready at 14:13:34. The companion host starts at 14:13:34 and reports ready at 14:13:50. These are existing service log timestamps, not a benchmark. They establish that host availability, not only a client socket retry, contributed to the observed delay. The companion waits for runtime startup, authorization, project initialization, discovery and background initialization before binding HTTP. The logs do not isolate those operations' individual costs or establish the reporting device's total reconnect time.

Installer progress now distinguishes staging, state preservation, backend installation/readiness, host identity verification, reconnect and restoration. These stages stream over the installer's stderr to the hosting desktop without changing the stdout result contract. Remote clients can remain offline during service replacement. A matching version banner is insufficient for a combined client update; the saved request must confirm completion for the same host and exact release. A changed client offer stops the plan before download or installation.

## Provider stream failures after an update

`responseStreamDisconnected` and “websocket closed by server before response.completed” originate in Codex's provider response stream. They do not identify the browser-to-Tot socket. Read-only native projection inspection on Nov 2 found completed retry items with this code whose runs also completed, including a run requested at 21:14:20Z and completed at 21:18:54Z. Similar recovered failures occurred before today's update. This evidence does not attribute the provider disconnect to the update or identify the screenshot's exact run.

The main timeline used to admit every error through its notice filter, bypassing the activity filter's exclusion of recovered retries. It now hides only completed items carrying native retry metadata. Running retries, failed retry exhaustion and errors without retry metadata remain visible. Run outcome remains owned by native terminal events. No command is resubmitted and no provider failure is relabeled as successful because a client reconnects.

Targeted fixture checks cover completion correlation, changed offers, stage ordering, rollback, busy/stop boundaries, provider retry outcomes and uncertain-send reconnection. They are not an installed Linux/Mac/phone update acceptance run. No production update, installation, restart or release publication was performed for this investigation. Per-device latency and real packaged stage rendering still need an authorized update window.
