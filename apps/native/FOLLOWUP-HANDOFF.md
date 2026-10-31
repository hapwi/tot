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


## Mobile browser follow-up and build 46

PR https://github.com/hapwi/tot/pull/286 was opened with implementation commit `a5ca8baaa0a08acc2929b1e06172fd0f376d86c6`. The subsequent mobile-browser report extends that same PR. Its required check also failed before running any steps because of the Actions budget, run `41227265442`, check `124613912290`.

Measured native WebPage before the fix on the iPhone simulator, on real Brave search and Google pages:

- User agent identified `iPhone` but ended at `(KHTML, like Gecko)` with no `Mobile` token.
- CSS/visual/document/scroll widths were all 402; screen width 402, DPR 3, visual scale 1 and offsetTop 0. Viewport meta was device-width on both sites. The 874-pixel visible height fills the screen behind the requested floating controls.
- Navigation content mode was `recommended`. An explicit `mobile` trial left the same UA and viewport. That trial is removed from the final source; forcing content mode did not fix the difference.

Safari was inspected in the same dedicated iPhone simulator, using public pages only. Google rendered its mobile layout; Safari reported `IsLoadedUsingDesktopUserAgent=false`. Its real network user agent from `https://httpbingo.org/user-agent` was:

```text
Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1
```

The public BrowserLeaks JavaScript table, after expanding its observed More control, reported Safari DPR 3, `window.innerWidth` 402, `div.clientWidth` 402 and `window.innerHeight` 714. Safari reserves browser chrome; Tot's requested floating full-screen interface does not. There is no evidence here of a desktop-width viewport or unintended page zoom. The overlay can cover a site's own header; hiding Tot's controls leaves the small floating exit/restore group and preserves the same page frame.

The production fix copies `WKWebViewConfiguration().applicationNameForUserAgent` into `WebPage.Configuration.applicationNameForUserAgent`. On this platform the native getter supplies `Mobile/15E148`. This restores WebKit's own mobile suffix without a hardcoded UA, OS version, Safari token or content-mode override. Both real native pages retain the same 402-pixel viewport and scale 1 after the change. UA-based sites now receive the platform mobile token; no claim is made that every site's browser-detection heuristic has been tested. The supplied screenshot alone was not used as proof of a UA problem.

Browser diagnostics and public-reference tests are DEBUG/test-only. Safari reference cases require explicit `TOT_TEST_SAFARI_REFERENCE=1` and their prepared public domain. They do not inspect another Safari tab, copy Safari sessions into Tot or use any private browsing API. A JavaScript-URL experiment was refused by Safari and left an alert; that experiment was abandoned in favor of the read-only server echo and public diagnostic table. The simulator Safari process was restarted to clear that experiment. The actual phone's Safari and its tabs were not touched.

Focused executed commands, from the Mac staging directory via SSH:

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/BrowserOverlayTests/testNativeMobileViewportMetrics -resultBundlePath Evidence/browser-mobile-diagnosis-9.xcresult test
```

Baseline measurement passed, 23.372 seconds. Start chunk `d9f92d`, session `66141`; measurements chunk `40bd09`.

```sh
TEST_RUNNER_TOT_TEST_SAFARI_REFERENCE=1 xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/BrowserOverlayTests/testSafariMobileReference -only-testing:TotUITests/BrowserOverlayTests/testNativeMobileViewportMetrics -only-testing:TotUITests/BrowserOverlayTests/testFloatingControlsOverLightWebsite -resultBundlePath Evidence/browser-mobile-fixed-13.xcresult test
```

Passed. Floating/light website 26.696 seconds, real native mobile metrics 15.978 seconds, Safari server reference 2.613 seconds. Start chunk `5c0248`, session `35746`; outcomes `ff1633` and `e6b2a6`. Native assertions require iPhone plus the platform Mobile suffix, device-width CSS viewport, scale 1 and no horizontal overflow. Search/navigation/reload/exit and both floating-control modes still pass.

```sh
TEST_RUNNER_TOT_TEST_SAFARI_REFERENCE=1 xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Debug -destination 'platform=iOS Simulator,name=Tot Standard Review' -derivedDataPath DerivedData -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/BrowserOverlayTests/testSafariViewportReference -resultBundlePath Evidence/safari-viewport-reference-15.xcresult test
```

Passed, 8.126 seconds. Start chunk `33be64`, session `85605`; measured Safari values and outcome chunk `433cf9`. An earlier query failed because the site's details were collapsed. The corrected reference opens the observed More control before measuring. The latest additional test-only domain guards were not separately rerun; they retain the executed prepared-domain path and skip other domains.

Build 46 uses the same Release signing command documented above. `Evidence/build46-signed.exit` is 0. Native check chunk `9171e7` verified its exit marker, `codesign --verify --deep --strict` and CFBundleVersion 46. No production code after that signed build changed.

Installation command:

```sh
xcrun devicectl device install app --device iPhone DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app --json-output /tmp/tot-build46-install.json
```

It failed before transfer because CoreDevice could assert no trusted connectivity/services/power state; chunk `d35335`, log `Evidence/build46-install.log`. Device inventory independently showed the physical iPhone unavailable, chunk `433cf9`. **Build 46 installation and its real-phone UA check remain blocked. Build 45 is the last independently verified installed build.** Its source and earlier native acceptance are recorded above. The signed build 46 and its prepared read-only phone test are ready for the same authorized data-preserving update when the phone reconnects. Do not clear data or pair again.

The needs-input report for this physical prerequisite was rejected by the report endpoint with `{"error":"Context must be text of at most 300 characters."}`. The command returned that error in chunk `f9ff11`. It was not retried. The final handoff must retain this reporting error and the missing installation, rather than treating a saved report as approval or completion.
