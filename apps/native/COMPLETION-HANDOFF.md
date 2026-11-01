# Native completion cards and result details

Checkout `/home/hapwi/github/tot`, branch `fix/ios-chat-viewport`. Follow-up base `65aa464f73cf701521aede3b99dc4d131f7f0af6`; prerequisite PR #284 base `832036d39616e56e56942f0cf7cd0fe3db1eb500`. The clean shared checkout was on main `abeaefa99df00a5e4a275fe0abc498a7a59d1e4a`; that branch and its work were preserved. The existing native branch owns this follow-up. No agents or worktrees were created.

## Root causes and changes

The supplied desktop and native screenshots show the same continuing conversation. Read-only `/api/state?messages=150` inspection proves the missing worker facts already reach the host's native message projection. Three results at 18:24, 20:22 and 20:58 were grouped with a 17:14 assistant response by the original assignment `work_id`, behind 46 newer messages. Their data was not lost. Both restored state and live state invalidations used that same incorrect native grouping.

Desktop `web/src/components/chat/timeline.tsx` keeps each canonical visible turn item at its own position. Its `workerUpdate` parser accepts signed `tot-fact` messages. The read-only T3 reference `ChatView.tsx` also renders server visible turn items separately. `ConversationRow.workerResult` now models a worker result as its own message, with stable identity/time and reply-jump lookup. It does not borrow the original request's activity group or append a duplicate task card. Existing history readers retain their anchor; bottom following remains conditional on the reader's position. Internal tool rows and actionable approval handling are unchanged.

The card retains its accepted glass material. Exact source-message/task associations drive Reply, Thread and Work details. Reply retains both the message reference and task context. Thread navigation retains the worker environment. Finished is a historical run result, separate from the current task's status and permissions.

The physical build-48 check exposed the reported white Markdown block. Native `WorkerResult` stripped only the first generated `>` prefix; desktop strips them on every line. The multiline fix removes the envelope while preserving genuine nested quotes. Separately, EnrichedMarkdown 0.4.0's `BlockDecorationConfig.blockquoteBackgroundColor` defaults to fixed near-white RGB(0.98,0.98,0.99); its quote text resolves semantic dark-mode colors. An outer SwiftUI foreground does not theme that UIKit background drawer. `MarkdownView` now explicitly configures adaptive quote foreground/background/border. Result links retain underlining and use a high-contrast foreground. No package upgrade or third-party source patch was needed.

Expanded details replace the collapsed preview. Full result text appears once. Paragraph spacing is compact, and Work details/Copy share one footer. Short complete previews remain readable without an unnecessary Details control. Accessible copy, reply, task and thread actions remain. Source changes are recorded by the branch diff; final head, artifacts, native exits and delivery evidence are saved in ignored `Evidence/completion50-exact-run-handoff.json`.

## Focused evidence

All Mac commands below run from `~/Developer/Tot-iOS-20261031` through `ssh mac`. Provider command-item IDs are not exposed by this shell facade; native chunk/session references are retained. No proof IDs were invented.

The failing-first regression was committed as `9f0c1d01` before the projection fix. Exact command:

```sh
Tests/run-protocol-checks.sh --completion-cards
```

Baseline exited 133, chunk `f26c83`, with:

```text
A finished worker fact belongs at its own canonical time, not the original task response four hours earlier
```

After the row fix it passed, chunk `d3bbda`. A second literal multi-paragraph quoted-result check reproduced the envelope error, exit133 / `05e023`. After multiline unquoting, the same focused command passed, `d421ff`:

```text
Native thread cards: exact result/run ownership, environment, fact provenance and working-pill transitions passed
Completion chronology: live and restored runless worker facts follow newer conversation, preserve message identity and expose summaries: passed
```

Read-only actual host and earlier-page verification, without a new grant, database write or stored credential:

```sh
node apps/native/Tools/verify-completion-projection.mjs
```

Passed on the current source, native completion `935493`. All 16 existing worker facts decoded and retained distinct chronological cards and summaries. The tool passes the existing API records through the native Foundation decoder and row projection on the Mac. It sends no message.

Final simulator acceptance:

```sh
xcodebuild -project Tot.xcodeproj -scheme "Tot iOS" -configuration Debug -destination "platform=iOS Simulator,name=Tot Standard Review" -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/ViewportTests/testExpandedResultThemes -only-testing:TotUITests/ViewportTests/testCompletionChronologyLiveAndRestored -resultBundlePath Evidence/completion50-themes.xcresult test
```

Passed, 2 cases / zero failures, native completion `0a6054`. Live insertion, restored history, task/reply context, details and reading-position checks pass. Genuine quotes and both HTTPS links render in light and dark modes; tapping each opens the exact URL in Tot's native browser and returns to the card. The expanded first paragraph occurs once. Actual screenshots and accessibility-frame metrics were exported and inspected. The earlier keyboard/activity case also passed (42.875s) in `completion48-native.xcresult`; that bundle's separate card-query failures were diagnostic locator failures, resolved by using the actual stable `tot.message` accessibility root. A clean card acceptance then passed in `completion48-actions.xcresult`, 38.674s, completion `ca3fe8`.

Rendered pixels, not only theme constants, were checked inside each quote and link's native accessibility frame:

```sh
python3 apps/native/Tools/check-result-contrast.py apps/native/Evidence/result50-simulator-dark.png apps/native/Evidence/result50-simulator-dark-metrics.json
python3 apps/native/Tools/check-result-contrast.py apps/native/Evidence/result50-simulator-light.png apps/native/Evidence/result50-simulator-light-metrics.json
```

Passed, chunk `8c3472`. Dark quote/link contrast 12.76:1 (background37/39/44, text236/237/239). Light quote/link contrast13.06:1 (background238/242/247, text29/40/64). The script samples actual PNG glyph/background pixels in accessibility-bounded regions and computes relative luminance; it does not infer rendering from source. An initial optional Pillow import was unavailable; the final tool uses the already installed ffmpeg plus Python standard library. No dependency was installed.

## Device delivery and physical checks

Build48 was installed in place and independently confirmed by device inventory (`458263`). The actual existing completion appeared in native history and after full process reopen, with summary, actions and draft equality intact. Exact command:

```sh
node apps/native/Tools/verify-phone-completion.mjs
```

Passed, `10ff69`, 1 test / zero failures, 25.776s. Its exact native xcodebuild command is saved in `Evidence/completion48-phone-command.json`. The real screenshot then exposed the quoted-details/theme issue above. Build49 signed successfully but was not installed; build50 includes the full correction.

A temporary Debug build50, in isolated `DerivedDataDeviceAppearance50`, enables only the isolated native appearance fixture. It uses a separate fixture instance/draft and never replaces the saved host grant. The physical appearance test reads the real draft before entering the fixture and checks it again after both themes. The final installed user app must be the signed Release50 artifact from `DerivedDataDevice`.

Physical theme command:

```sh
TEST_RUNNER_TOT_TEST_PHYSICAL_RESULT_THEMES=1 xcodebuild -project Tot.xcodeproj -scheme "Tot iOS" -configuration Debug -destination "platform=iOS,name=iPhone" -derivedDataPath DerivedDataDeviceAppearance50 -clonedSourcePackagesDirPath DerivedDataDevice/SourcePackages -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/ViewportTests/testExpandedResultThemes -resultBundlePath Evidence/completion50-phone-themes-retry.xcresult test-without-building
```

The first `completion50-phone-themes.xcresult` attempt failed before tests started because UI automation initialization timed out, chunk `42171e`. The retry reported `Unlock iPhone to Continue`; needs-input receipt `eb4f291c280b8bc071404a2f7ffac2d1`. This is a physical prerequisite, not evidence of a passing appearance test. Final physical outcome and Release installation are recorded in the exact-run handoff and appended below when available.

Release signing command, launched in the logged-in Mac Terminal:

```sh
bash ~/Developer/Tot-iOS-20261031/Evidence/build50-final-signed.sh
```

Its exact build command:

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Release -destination 'generic/platform=iOS' -derivedDataPath DerivedDataDevice -allowProvisioningUpdates build-for-testing
```

Exit marker is0, chunk `2f1a95`. Signature, bundle metadata, installation and independent inventory must be checked before claiming final delivery. All data-preserving installs use the same `dev.tot.native` bundle and signing team; no uninstall, data clear, pairing replacement, provider turn or host restart was performed.

## Decisions and limits

Model the Domain shaped the independent worker-result row. Prove It Works required actual host history, native rendering and device execution; a renderer existing in source was insufficient. The contrast check uses rendered pixels and native element bounds. Broad review, routine full-suite checks, multi-agent work and speculative transport replacement were omitted under user/repository scope.

PR #286 remains stacked on #284. Earlier GitHub Actions attempts were budget-blocked; the latest run executes and fails the five backend harness cases recorded below. No bypass or merge was performed. The prior physical app-switcher appearance limitation is separate and remains unverified by this follow-up. HTTPS result links are tested; desktop-local filesystem references retain the existing secure-browser restriction and are not converted into remote file access. Detailed worker-thread transport retains its existing supported read path.


## Final build-50 delivery and remaining blockers

The final signed Release build was installed in place, exit0 / native chunk `a60508`, after checking signature and CFBundleVersion50. Independent `devicectl` inventory returned success with bundle `dev.tot.native`, version0.6.0, build50; readback chunk `608abf`. Exact inventory command:

```sh
xcrun devicectl device info apps --device iPhone --filter "bundleIdentifier == 'dev.tot.native'" --json-output /tmp/tot-build50-final-info.json
```

Final normal launch also succeeded, chunk `f6b24c`:

```sh
xcrun devicectl device process launch --device iPhone dev.tot.native --json-output /tmp/tot-build50-final-launch.json
```

No uninstall or data reset was used. The build includes the earlier accepted viewport/bubble, cards/pills, reconnect/privacy and browser fixes plus the completion chronology and expanded-details corrections. Final draft equality and physical theme appearance are **not verified on build50**.

The physical Debug appearance retry exited65, completion `e73d45`. After an unlock preparation warning, XCTest failed on its first normal-app snapshot with **Not authorized for performing UI testing actions**, before entering either appearance fixture. Native extraction `c2d4ea`; needs-input receipt `b957e7e5b6579dd3f68ce64c947f8247`. Developer mode was enabled, but that did not grant UI-testing access. No OS security bypass was attempted.

After restoring final Release50, the exact existing-history/draft acceptance command was:

```sh
node apps/native/Tools/verify-phone-completion.mjs 50
```

It exited65, native completion `799901`, because the test runner timed out enabling automation mode before any case ran. Its exact expanded command and existing source-message ID are in ignored `Evidence/completion50-phone-command.json`; result bundle `Evidence/completion50-phone.xcresult`. This is not a product assertion failure or a passing device check. Build48's genuine history/reopen/draft acceptance remains the last passing physical completion check. Build50's genuine quotes, HTTPS links, light/dark contrast and full card layout remain physically unverified. Installation success does not resolve that acceptance criterion.

Required CI at implementation head `81e789ef1eda4a20af248265c902689533be4239` ran in GitHub Actions run `41262722053`, job `124719095580`, and exited1. Five cases fail: coordinator ownership/instruction defaults; private-child execution-role scoping; coalesced progress wake frequency; settling routine progress after a silent turn; and redelivery after a failed coordinator turn. The exact executed `node --test ...` command is retained from the native CI log in the exact-run JSON. `git diff 65aa464f73cf701521aede3b99dc4d131f7f0af6..81e789ef -- src backend test` is empty. Those affected implementation/tests were not changed by this follow-up; baseline execution was not separately established. Do not patch unrelated backend policy to bypass this gate. PR286 is unmerged. Current CI failures supersede the historical Actions-budget blocker.

The local exact-run handoff retains full commands, outcomes, native transcript references and final source/delivery metadata. Provider command-item IDs remain unavailable; missing native proof IDs are a handoff limitation, not substituted with receipt or chunk IDs. Reports do not establish review eligibility.
