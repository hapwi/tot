# Tot for iPhone

A native SwiftUI client for the user's existing Tot host. Requires iOS 27 and Xcode 27.1 / Swift 6.4. The host retains conversation, projects, provider authentication, tasks and execution. This app starts no service and never connects to a separate T3 installation.

Open Settings → Machines on the Tot host and create an HTTPS pairing link with the intended access. Paste it into the app. Credentials stay in device-only Keychain; protected drafts retain uncertain submissions with the same ID. Disconnecting leaves host history intact. Backgrounding suspends the stream; foregrounding reconnects and refreshes. Offline sending is explicit and never automatically replayed.

The main screen contains the continuing conversation, paginated history, native streamed Markdown, project activity cards, attachments, reply references and task context. The compact glass composer expands from an idle pill into two rows above the keyboard. Its width-constrained UIKit text editor wraps long words, grows to a cap and enables scrolling only for genuine overflow. Scrolling the conversation dismisses the keyboard and preserves the draft. Scrolling inside the editor keeps the keyboard open. It retains focus on send and keeps the next draft separate from the outgoing receipt. Screenshot PNG, JPEG and HEIC imports, local file drops, the photo library, Files and image paste use the host’s normal attachment API. The chat toolbar opens Tasks, Provider limits and Settings. Tasks and Provider limits open in resizable sheets. Settings and Projects use native back navigation. The glass activity dock groups real Tot-owned workers by project and environment, with exact threads, verified questions and guarded pause/resume actions. The Tasks screen separates active, queued and finished work and links to schedules and worker threads. Questions and approval requests appear in their owning conversation. The host enforces all scopes and exact request identities. Answers and approvals require an explicit action. Requests with uncertain answers require host reconciliation.

## Development

Run `python3 apps/native/Tools/generate-project.py` after adding Swift files. Copy `Config/Local.xcconfig.example` to the ignored `Config/Local.xcconfig` to select a development team. Do not commit credentials, pairing links, device IDs or local build products. Numeric bundle metadata is development metadata, not release evidence.

The shared iPhone simulator uses the same `dev.tot.native` app identity for every revision so installing a new build replaces the old one without clearing its data. Use build numbers to distinguish revisions. Use the [simulator QA runner](../../docs/build-storage.md#iphone-simulator-qa) for repeat tests on a dedicated simulator. Only override `TOT_IOS_SIMULATOR_BUNDLE_ID` on a dedicated simulator when a test explicitly needs isolated app data.

The main conversation keeps its native Liquid Glass composer and dictation. Project and persona conversations use SwiftUI. Chats uses a native SwiftUI list. Pull request activity in Tot and project chats opens the native review detail screen. Advanced host settings editors open in a separate full-screen Rune workspace. The iOS target excludes desktop Chromium and desktop microphone processing. On the build Mac, install Rust and the iPhone and simulator targets with `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`. Intel simulators additionally need `x86_64-apple-ios`. Xcode builds the locked crate as a target dependency.

The shared orb, limits, thread, composer, theme palette and brand assets are generated with Node and the repository’s locked dependencies before Xcode starts. The wrapper below builds those inputs locally, then Xcode’s sandboxed “Bundle native resources” phase packages only the generated files. For Xcode’s GUI or a separate Mac, run `apps/native/Tools/build-panels.sh /absolute/output/directory` in the checkout and copy the entire result if needed. Set `TOT_IOS_PREBUILT_PANELS` to that absolute path in `Config/Local.xcconfig` for the GUI or pass it as an Xcode command-line build setting.

On the Mac, from this directory:

```sh
Tests/run-protocol-checks.sh
Tools/xcodebuild.sh -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath DerivedData CODE_SIGNING_ALLOWED=NO build
```

From the repository root, `node apps/native/Tests/check-contract.mjs .` checks the client calls against current Tot route/scopes and companion tables. This is a source contract check, not live acceptance.

## Provenance and scope

The starting source was recovered from the user's retained Tot native work and Mac staging directory on 2026-10-31. It had not been delivered in this checkout. Only the iOS target is included. T3 Checker mobile source was inspected read-only for connection ownership, background subscriptions, transcript following, composer and work disclosure patterns. The T3-derived timestamp parser and image preparation preserve attribution; the bundled `Shared/Upstream/T3-LICENSE.txt` contains the MIT terms.

The design keeps typed connection records, exact pending decisions, stable submission payloads and a single observable connection owner. Hapstack's Model the Domain principle guided those boundaries. Prove It Works requires separate wire checks, real rendered screens and installation evidence. Parallel design exploration and independent review are omitted under the user's no-subagent and focused-validation instructions.

A complete client around the existing Tot projection was selected over importing T3's mobile runtime, which would introduce its separate account and workspace graph. Native controls provide Liquid Glass above opaque content. The current Apple guidance was read at https://developer.apple.com/videos/play/wwdc2026/269/, https://developer.apple.com/videos/play/wwdc2026/8120/, https://developer.apple.com/documentation/TechnologyOverviews/liquid-glass and https://developer.apple.com/design/human-interface-guidelines/materials.

Settings includes personal preferences, projects and automation, integrations, and host controls. These settings and task review use SwiftUI and communicate with the paired host through the native transport. The build also bundles desktop’s pure persona and context-link rules for the native composer.

The redesigned chat keeps the transcript opaque and reserves Liquid Glass for controls. Compare the reference app’s `GlassSurface.tsx`, `ThreadScreenHost.tsx`, `ThreadDetailScreen.tsx` and `SettingsRouteScreen.tsx` with [Apple’s Liquid Glass guidance](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass) and [Materials guidance](https://developer.apple.com/design/human-interface-guidelines/materials).

The WebKit browser opens full screen with the page inside the device’s safe area. Its bottom toolbar contains navigation, address/search, reload and close. Hide the address bar for a compact view, then tap the site name to restore it. The status bar uses the site’s theme or background color when available. Fitting pages do not bounce sideways, and wider content remains horizontally scrollable. Website cookies persist in this app’s WebKit storage. Safari and desktop sessions are not copied; Tot pairing credentials are never forwarded. Plain text searches use Brave Search. Bare public hosts use HTTPS; loopback addresses and host/port input follow the desktop’s HTTP rules. Unencrypted pages are labeled. Navigation to another HTTP host requires confirmation. Localhost refers to the phone; use an already reachable computer address and port. No server, tunnel or network exposure is created.

Markdown uses Software Mansion’s standalone native `EnrichedMarkdown` core package, pinned to 0.4.0 / `52ae77e1ab738443034be6268c24a77d541d23bc`. The MIT and md4c notices are bundled. Its background renderer coalesces superseded input. Optional math and syntax-highlighting products are not linked; formulas remain literal text and code has native copy/scrolling without colored syntax. The dependency manifest also resolves an optional RaTeX binary artifact, which is not linked into Tot.

Published HTML opens in a sandboxed viewer, and published video uses the system player. Desktop Work area, host file editing and remote desktop browser control are excluded. Provider and plugin management follow the paired host’s grants and provider capabilities. Worker inspection uses supported reads while foregrounded. Some website sign-in popups, external app schemes, downloads, extensions and native APIs need a full browser. Authenticated attachment viewing uses Tot’s same-origin media client, not global Markdown request headers. No unsupported action is simulated.

Worker completion cards are historical run results, separate from the current task state. Each signed result keeps its own message identity and completion time even when its `work_id` refers to an older assignment. Live refreshes, restored snapshots and older pages use the same row projection. Result actions retain the exact task and worker environment.

Expanded result details replace their compact preview. The shared Markdown theme assigns adaptive quote foreground/background colors; result links retain a contrasting underline. [Completion parity evidence](COMPLETION-HANDOFF.md) records the focused checks and device delivery.

Native Apple notifications, protected conversation restoration, host recovery guidance and everyday workflows are described in [results and recovery](../../docs/reliable-workflows.md). Native alerts require a push-enabled explicit App ID, a matching paid-team provisioning profile, host APNs configuration and the user’s iPhone notification permission.
