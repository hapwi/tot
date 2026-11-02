# Backend installer diagnostics

The desktop app saves failed backend installer output under `installer-diagnostics` in its Electron user-data directory. On Linux this is normally `~/.config/tot-desktop/installer-diagnostics`. Each failed attempt has a separate JSON file containing stdout, stderr, process exit information and the observation time. The directory and files are private to the user. The Node version in this JSON describes the desktop process; stderr includes the installer runtime's version when Node prints it.

The update card shows the installer error message, including coded Node errors and DOM exceptions, with local paths hidden. A Node version footer is not an installer failure reason. Saving diagnostics is best effort and never replaces the original update failure.

An authorized update already supports a guarded pause when the owned backend advertises restart continuation and continuation is enabled globally or for that project. Uncertain input delivery, provider decisions, explicit stops, holds and non-resumable sessions defer that pause. The native backend records restart effects, keeps native queue identities, and uses deterministic continuation message and command identities. Tot adopts the resulting continuation edge rather than dispatching the original request again. A failed installer restores the source runtime and releases the update hold before restarting it.

The diagnostics change does not enable continuation or change any stop or hold. Do not treat a version banner, a passing fixture, or a successful database copy as proof of the cause of a historical installation failure. A live installation test needs separate authorization and safely coordinated active work.
