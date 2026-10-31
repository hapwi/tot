# iPhone viewport, cards, recovery and browser follow-up

Bound checkout `/home/hapwi/github/tot`. Branch `fix/ios-chat-viewport`.
The bound checkout started on main `7e04fa926b762f668faa5988f852078df24e70d8`.
Implementation base is PR #284 head `832036d39616e56e56942f0cf7cd0fe3db1eb500`, branch `feat/native-ios`. That prerequisite is still open. This follow-up is a stacked PR, not permission to merge or activate unrelated work.

## Accepted scope and findings

- The list observed content/container heights but not its usable height after safe-area insets. The composer, keyboard and dock can change those insets without changing the observed dimensions. Follow now observes usable height and dock geometry. Scrolled-up readers retain top anchoring and never receive the guarded follow action. The jump control is an overlay and no longer changes its own dock height. A scaled activity row reserves the dock space, matching desktop's stable row.
- The exact supplied “See” screenshots showed optimistic native Text becoming a full-width async Markdown view on acknowledgement. Both states now use one synchronously measured, selectable native text renderer, with inline Markdown and whitespace retained. Long text wraps within the row; the existing long-message fold remains. Full block Markdown rendering remains in assistant replies.
- Desktop sources compared include `conversation.tsx`, `chat/timeline.tsx`, `chat/worker-update.tsx`, `chat/message-extras.tsx`, `chat/background-activity.tsx`, `lib/chat/outcome-hosts.ts`, `lib/outcomes.ts`, and `lib/chat/background-visibility.ts`. The read-only T3 reference's ChatView composer-overlay measurement was also inspected.
- iOS now decodes exact result-message/run associations and result narratives. Server-created worker facts receive compact Finished/Needs attention/No result cards with details and reply. Task outcome cards open exact existing threads, task details and task-context reply. Worker environments are retained. The glass material is unchanged; content has one title, a short summary, one status and neutral accessible actions. Single-thread titles are not repeated in a second row.
- Active/queued/held/budget-wait work does not create a full conversation outcome card. That work belongs in the composer dock. An inspectable outcome anchors to an explicit result message; when only a run association exists, its first matching response is stable as unrelated later replies arrive. No adjacency or task-title matching is used. Native fixture checks insertion/removal while reading history; Foundation checks prove that later shared-run replies do not move the fallback host.
- The public native SSE feed has snapshot/reply/append/run/activity frames, plus revision invalidations. Desktop additionally consumes native turn-item and child updates. The coordinator pill now returns when new activity follows a reply, leaves when answered, and never exposes internal worker tool rows. Existing approval/question controls remain independent and actionable. No live approval, pause, resume or worker launch was exercised.
- Blanket RootView privacySensitive redaction hid SwiftUI controls under capture while UIKit Markdown/drafts survived. The reconnect screen also rendered blank in the captured native reproduction. Removing that blanket flag fixed the A/B check. A synchronous window-wide opaque Tot cover now hides all app content on resign/background and is removed on activation, including presented browser/sheets. Keyboard dismissal prevents a keyboard/draft fragment remaining in the preview. The actual simulator app-switcher image was inspected and shows the coherent private cover.
- A previously paired host has a dedicated reconnect screen, truthful automatic retry, a host-name-only address, a manual retry, and a reversible path to choose another host. It preserves the existing grant and draft. Warm disconnects retain the conversation. No token or pairing-link contents are rendered there.
- Browser controls now overlay an edge-to-edge WebView in both modes. There is no opaque header or reserved strip, and the info button is removed. Search, navigation, reload, HTTP confirmation, isolated website storage and exit remain. A real light-background website was inspected in both modes and its WebView frame is unchanged when controls hide.

## Verification and delivery evidence

Mac staging is `~/Developer/Tot-iOS-20261031`, with separate `DerivedData` and `DerivedDataDevice`. No host/client runtime artifacts were rebuilt or restarted. Logs, xcresults and private screenshots are retained under its `Evidence/`; selected copies are in ignored `apps/native/Evidence/` locally.

Commands were executed through the native command tool. The available tool return includes chunk/session IDs, not the full provider-native command-item IDs; Tot must resolve those from this exact run's records rather than treating a report as verification.

- `python3 apps/native/Tools/generate-project.py` passed. Local and Mac generated project SHA256 are `437de37623eb552c672504f9805b5cc9bed098174bc707594f8269ec0c15cb8e`.
- `node apps/native/Tests/check-contract.mjs .` passed. 13 API calls, scopes, appearances and accents. Latest chunk `5afbac`.
- `git diff --check` passed. Latest chunk `ebd499`.
- `ssh mac 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh'` passed. Chunk `83b3a5`, session `19583`. Includes fact provenance, exact result-over-run ownership, no active full card, stable fallback placement, exact worker environment, working-pill transitions, existing internal-row filtering, draft receipt and recovery, SSE framing and state decoding.

The following focused simulator command ran from the Mac staging directory via SSH:

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/ViewportTests -only-testing:TotUITests/ReconnectionTests -only-testing:TotUITests/BrowserOverlayTests -resultBundlePath Evidence/native-final-6.xcresult test
```

Native command start chunk `9a774c`, session `3905`. The six non-browser cases passed. The browser case failed only because the test queried a StaticText heading that WebKit exposes as an Other element. Its hierarchy and actual rendered website were inspected. That locator was corrected and the complete browser case reran successfully below. Earlier baseline runs reproduce keyboard obscuring, scrolled-up displacement and acknowledgement expansion; they are diagnostic failures, not acceptance passes.

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/BrowserOverlayTests -resultBundlePath Evidence/browser-floating-final-7.xcresult test
```

Passed, 27.223 seconds. Start chunk `3e4af4`, session `68590`. Real page rendering, both overlay modes, search, back/forward, reload and exit.

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/BrowserOverlayTests -only-testing:TotUITests/ViewportTests/testThreadCardsAndWorkingPills -resultBundlePath Evidence/browser-card-final-8.xcresult test
```

Passed. Browser 25.839 seconds and final card 19.354 seconds. Start chunk `969816`, session `96552`; outcome chunk `0bf11f`. Light-appearance real website screenshots, full-screen geometry, unchanged card material, single title, thread/details actions and working pills. No general suite, lint or typecheck was run.

Signed release build 45 was built in the logged-in Mac Terminal so the existing signing keychain could authorize it:

```sh
cd ~/Developer/Tot-iOS-20261031
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Release -destination 'generic/platform=iOS' -derivedDataPath DerivedDataDevice -allowProvisioningUpdates build-for-testing
```

Exit marker `Evidence/build45-final-signed.exit` is 0. The corrected stable-ID phone-test bundle was rebuilt with the same command; `Evidence/build45-phone-tests.exit` is 0. Native verification chunk `ecbf38`. `codesign --verify --deep --strict DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app` passed.

```sh
xcrun devicectl device install app --device iPhone DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app --json-output /tmp/tot-build45-install.json
xcrun devicectl device info apps --device iPhone --filter "bundleIdentifier == 'dev.tot.native'" --json-output /tmp/tot-build45-info.json
```

Installation passed without uninstalling or clearing data. Start chunk `743cb3`, completion `d9e469`. Device app inventory independently reports Tot / dev.tot.native / 0.6.0 / build 45. An earlier disconnect made the phone unavailable; it subsequently returned. Builds 43 and 44 were interim installations and are superseded by 45.

Final physical iPhone acceptance passed, one test and zero failures, 21.773 seconds. The exact command was executed via SSH from the Mac staging directory:

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Release -destination 'platform=iOS,name=iPhone' -derivedDataPath DerivedDataDevice -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/PhoneViewportTests -resultBundlePath Evidence/build45-phone-verified.xcresult test-without-building
```

Start chunk `a11d1a`, session `21431`, native exit-0 completion chunk `1d0fcf`. It launched the real installed app, retained its authenticated host, positioned the latest message above the keyboard/dock, preserved the original draft through normal background and process termination/relaunch, and returned without pairing again. No phone draft was typed into or overwritten, and no chat message was sent. Earlier phone harness failures used a recycled index and then hit XCTest's 128-character identifier subscript limit. A stable-ID NSPredicate locator corrected both; the final check above passes. The actual private app-switcher cover was visually verified on the simulator. The phone background/reopen flow was verified separately.

Baseline failing native reproduction included:

```text
XCTAssertLessThanOrEqual failed: ("753.0") is greater than ("454.0")
XCTAssertLessThanOrEqual failed: ("753.0") is greater than ("394.0")
```

After the fix:

```text
Test Case '-[TotUITests.ViewportTests testKeyboardAndActivityAnchoring]' passed (40.342 seconds).
Test Case '-[TotUITests.ViewportTests testSentBubbleSizing]' passed (21.917 seconds).
Test Case '-[TotUITests.PhoneViewportTests testPairedViewportAndLifecycle]' passed (21.773 seconds).
** TEST EXECUTE SUCCEEDED **
```

Inspected visual evidence in ignored local `apps/native/Evidence/` includes `private-preview6.png`, `reconnecting.png`, `browser-light-final.png`, `browser-expanded-final.png`, `card-final.png`, `phone45-keyboard.png` and `phone45-reopened.png`. The simulator app-switcher image shows the complete opaque branded cover. Both light-site images show website content up to the screen/status area, with floating controls and no black reserved header. The full-size native xcresults and their exported attachments remain on the Mac. No durable proof-upload capability was available in this run; do not invent proof IDs or treat local paths as uploaded proof.

## Limits and remaining delivery

The detailed worker sheet still uses the existing supported five-second read path rather than desktop's full cursor-driven native thread transport. This follow-up implements the requested customer-facing cards and pills; it does not claim complete transport/editor parity. Production host-disconnect simulation, manual cross-app dragging, live approvals and worker controls were not exercised. The reconnect/recovery screen uses an isolated native fixture, and the phone check reads its real existing connection/draft without sending messages.

PR #284's required “Milestone and focused harness” check is blocked by the GitHub Actions budget. Run `41199146579`, check `124531309034`, has zero executed steps; its annotation states “The job was not started because an Actions budget is preventing further use.” No billing change, check bypass, prerequisite merge, release publication or host activation was attempted.

Hapstack's Model the Domain principle shaped explicit outcome eligibility, stable message provenance and exact worker references. All work was performed in one agent under the no-subagent instruction. General review and extra validation were omitted. Runtime failing-then-passing UI evidence is retained; an integrated native UI fixture made a separate failing-test-first source commit disproportionate.
