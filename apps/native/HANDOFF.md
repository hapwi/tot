# Native iOS exact-run handoff

Checkout `/home/hapwi/github/tot`. Branch `feat/native-ios`. Base HEAD `8edb6ddf6879d5b87e293d337c5e11ad59d48a80`.
Worker `mcp:a7c3b636-17f6-444b-a64d-b7c3d423430e` (provided by Tot after native tool discovery failed).

## Contract and workflow

Done requires an iOS 27 native app connected to Tot's existing HTTPS host, actual history and event transport, current task/decision projection, focused wire checks, inspected real simulator screens, and a signed iPhone installation and launch. A build alone is insufficient. Existing production services and unrelated projects remain untouched.

1. Frame. Inspect current Tot and retained native/reference sources; verify Mac SDK, device availability and signing.
2. Design. Keep the supported Tot HTTP/SSE boundary and native SwiftUI client. Import the retained iOS/shared source into this checkout. Exclude the unrelated macOS target and old handoffs.
3. Implement. Update native navigation and access, lifecycle/reconnect, Dynamic Type and reduced motion. Preserve Keychain credentials and stable message/decision identities.
4. Verify each unit. Source contract check, Mac Foundation protocol checks, actual iOS compile, focused UI inspection across size/appearance/accessibility, then signed build/install/launch.
5. Deliver. Focused PR through required checks and merge. No host activation or release publication.

Throughput checkpoint. Backend and credential compatibility are the risks. Reusing the existing typed client avoids a second backend or provider integration. Work proceeds sequentially in the shared checkout with one writer. Apple builds use a separate Mac staging directory and dedicated derived data, never running service artifacts or the retained native source directory. No subagents, general review or full suite.

## Decisions and observations

- Current Tot already allows paired history reads. The retained backend patch is obsolete and is not applied.
- The Mac has Xcode 27.1 and Swift 6.4. A physical iPhone 17 Pro Max is available (paired). Device identifiers remain private.
- Prior iPhone pairing grants are revoked. New app pairing must use the supported approved single-use invitation flow; another client's token will not be copied.
- Native t3_thread_list tools failed with connection, missing bound context and reauthentication errors. Tot supplied the exact worker ID; progress report receipt `043a5448786c77582017d6b7c304bab4` was saved.
- Wire types distinguish saved messages, live replies, tasks, worker references and pending decisions. The host owns all durable project state.

## Executed checks

- `node apps/native/Tests/check-contract.mjs /home/hapwi/github/tot` passed. 11 API calls, paired scopes, 3 appearances and 12 accents match. Command chunk `ff8677`.

## Pending

Mac protocol tests and builds; rendered UI inspection; real-host read and send/stream verification; signing/install/launch; PR/check/merge evidence. No acceptance claim yet.

## Additional executed evidence and corrections

- `ssh mac 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh && xcodebuild -project Tot.xcodeproj -scheme "Tot iOS" -configuration Debug -destination "generic/platform=iOS Simulator" -derivedDataPath DerivedData CODE_SIGNING_ALLOWED=NO build > /tmp/tot-ios-simulator-build.log 2>&1; result=$?; tail -35 /tmp/tot-ios-simulator-build.log; exit $result'` exited 0. Foundation checks and initial simulator compile passed. Unified exec session `86485`; output chunk `5a69e8`. These are tool output references, not native command item IDs.
- `node apps/native/Tools/verify-live-host.mjs` exited 0. The Swift client running on the Mac read authenticated state, existing messages/tasks, earlier history and the actual SSE revision/thread snapshot over the existing HTTPS host. Its temporary read grant was revoked. Session `9696`, output `263ed7`. Tokens stayed in memory and SSH stdin.
- Initial XCUI onboarding run passed with one test and zero failures. It did not pair. Unsigned simulator launch subsequently exposed a secure-storage error; normal ad hoc simulator signing resolved it. The app now distinguishes locked Keychain from other secure-storage errors.
- `node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' standard` exited 65. It paired successfully, loaded the real conversation and activity, and retained a draft across termination/relaunch. The status assertion used `Connected` but the native accessibility label is `Status, Connected`. Corrected the test locator.
- The next UI build failed because the system accessibilityReduceMotion environment value is read-only. Removed that override. The actual app still reads the system value. Debug UI automation can pause only the companion animation, without changing normal or Release behavior.
- The following UI run exposed retained text from the prior test's failed cleanup. Native draft retention was working. Updated the test to use the actual Select All menu before deleting its own test draft.
- Initial physical-device build under SSH exited 65 at codesign with `errSecInternalComponent`. The same Xcode build in the Mac's logged-in Terminal completed with `BUILD SUCCEEDED` and exit 0 in `Evidence/device-build.exit`. Final source still needs a fresh signed build before installing.
- One progress report was rejected with `A progress summary must be text of at most 600 characters.` No retry loop was started. Earlier progress receipts remain valid.

## Visual observations so far

Rendered onboarding was inspected at normal text size in light appearance. Real-host conversation and keyboard screenshots were inspected from the standard simulator XCUI result. The native toolbar, companion, live content, task dock and keyboard/composer were visible. The first conversation capture was taken before initial state loaded; tests now wait for the actual host task projection. Private screenshots and XCUI result bundles stay outside Git in the ignored Mac Evidence directory. No visual claim is based on a mockup.

- The genuine simulator send probe was accepted and Tot recorded `TOT_IOS_CONNECTION_OK` seven seconds later. Its UI assertion failed because a lazy transcript had scrolled into blank space. Switched latest-position requests to native `ScrollPosition` edges. The following primary-flow run passed, and its real transcript was visually inspected. The bounded initial message window retains lazy rows and uses native scroll edges instead of positioning against a sentinel below estimated row heights. The regression test requires accessible transcript content both initially and after relaunch, plus a visible genuine host reply in the send-probe run.
- Re-pairing now clears an old connection's error and freshness state. Decision views now exclude requests the backend already marks responding, while retaining exact pending identities and all permission gates.
- `node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' standard-scroll` exited 0 with one test and zero failures. It covered clipboard pairing, accessibility descriptions, keyboard draft/relaunch, host connection status, task navigation and Keychain persistence. The final source adds stricter transcript/decisions/workers assertions and is undergoing that run now.

- The eager-layout experiment was discarded. Draft editing uses a stable observable key-path binding and flushes the draft when leaving the foreground. UI tests wait for the complete typed value and exercise Home/background before process relaunch. Automatic full simulator diagnostic collection is disabled; focused failure screenshots and test results remain.

## Installation and native command evidence

The exact Tot-owned worker identity was confirmed in the live agents projection. Native command IDs are recovered read-only through `/api/agent` using that worker's exact environment/thread, never through the separate T3 app.

- `ssh mac 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh'` passed on the latest source. Native command item `turn-item:provider:codex:native-item:exec-213c2fc1-efbc-43f4-9ea8-3235948a5bdb`.
- `ssh mac 'cd ~/Developer/Tot-iOS-20261031 && test "$(cat Evidence/phone-build.exit)" = 0 && codesign --verify --deep --strict DerivedDataDevice/Build/Products/Debug-iphoneos/Tot.app'` passed. Native command item `turn-item:provider:codex:native-item:exec-6ac0aca2-46cc-4ec7-a5a4-3491adb2adf3`.
- `ssh mac 'xcrun devicectl device install app --device iPhone ~/Developer/Tot-iOS-20261031/DerivedDataDevice/Build/Products/Debug-iphoneos/Tot.app --json-output /tmp/tot-phone-install.json >/tmp/tot-phone-install.log 2>&1'` passed. The native receipt reports success and bundle `dev.tot.native`. Native command item `turn-item:provider:codex:native-item:exec-64946c8a-9e6f-40b0-9024-2fefea04cb8b`.
- `ssh mac 'xcrun devicectl device process launch --device iPhone dev.tot.native --json-output /tmp/tot-phone-launch.json >/tmp/tot-phone-launch.log 2>&1'` exited 0. Phone connection and interactive acceptance are still pending separately.

- First physical UI check found the phone still had an old revoked Tot record in Keychain despite the app not appearing in the initial installed-app inventory. Installation preserved that Keychain state. The app correctly refused writes and reported pairing required. A supported UI disconnect/re-pair is now being used with a new host-approved single-use invitation; host data and protected draft files are retained. No other client's token is reused.
- The compact AX5 run paired and rendered the app but failed on the test helper's assumption that the native text-selection menu always exposes Select All. Compact coverage is now a separate visual path through keyboard/settings/tasks/decisions/workers; draft persistence and actual send/reply are covered by standard-size and physical-device paths.

## Follow-up on reported draft/demo data

The user reported the installed iPhone appearing to show draft data rather than their live Tot. The installed bundle was verified as `dev.tot.native`, numeric version 0.6.0, build 37. The actual phone hierarchy showed HTTP 401, `This device needs a new pairing link`, and the expired/revoked-access composer placeholder. No shipping app source loads fixture, mock or demo conversation data; test fixtures are outside the app target. The phone retained an earlier revoked Keychain record, and the old startup route exposed the chat shell and any protected draft before host verification.

Build 38 changes startup to show a dedicated connection-status screen while unverified and to open re-pairing directly on revoked/expired access. The conversation and draft editor appear only after an authenticated state response for the expected host instance. Existing drafts and server history are retained. No automatic deletion, credential transfer or permission widening is used. No more conversation probe messages will be sent for this follow-up. Device acceptance will read the existing real host state and stream, and inspect real phone screens.

Physical build 38 and its read-only UI acceptance are in progress. Earlier device repair automation failed before establishing a new connection; it must not be counted as successful pairing. The maximum-text-size simulator automation reached native text-selection/menu assumptions and then an offscreen form header assumption; its final visual-only path is still pending.

## Latest accepted scope, still in progress

The user tested build 38 and requested additional work before the updated installation:

- Diagnose actual long-thread scrolling, overall/typing lag and streaming costs. Evaluate Software Mansion's standalone native Swift SDK, not React Native. Fix composer overflow and screenshot drop/attachment presentation, task cards matching current Tot, and neutral settings controls.
- Reorganize existing actual settings into native drill-down sections and toggles, preserving persistence, grants, connection and security. No invented settings.
- Reproduce/fix keyboard closing and reopening on send. Preserve focus, selection and drafts; use only a necessary safe live-host send probe.
- Compare with the actual shipped desktop/PWA information architecture, retain accessible workers, remove only obsolete features. Add a full-screen in-app browser with explicit exit/back/forward/reload, safe URL policy, persistent WebKit sessions where supported, and truthful localhost/host/Tailscale limitations. Preserve chat state. Verify a reachable user preview when possible.

The current reporting capability is the one in the latest browser/IA follow-up. Earlier capabilities have been superseded. No PR or commit has been created. The app is installed, but this expanded scope is unfinished.

### Current investigation

- `swiftui-pro/references/performance-plus.md` and pinned Hapstack benchmark/perf guidance were read. No performance speedup is claimed yet. The Mac has 10 cores; recent load averages were 3.25, 16.32, 46.85, so benchmark runs need care and interleaving.
- T3 Checker uses a fork of enriched-markdown in React Native, with memoized preparation, streaming coalescing and bounded measurement keys. Its source remains read-only.
- The native Swift SDK was cloned read-only for evaluation at `/tmp/tot-enriched-markdown-ios`. Tag 0.4.0 / HEAD is `52ae77e1ab738443034be6268c24a77d541d23bc`. MIT; iOS 16+; core product is native SwiftUI + C++/md4c, without React Native. Optional math and syntax products are separate. Package manifest includes an optional remote RaTeX binary target; consider resolution behavior and include only core unless justified. No package has been added to Tot yet.
- Existing `MarkdownView` reparses MarkdownDocument in init and AttributedString in body. `ConversationView` recomputes sorting/grouping and reads the entire value-type composer draft. Every keystroke mutates that draft and synchronously saves an atomic protected JSON file on MainActor. These are hypotheses to trace on the real long live conversation.
- Send focus root cause candidate is strong: `ComposerView.editable` becomes false whenever `draft.pending` is set, disabling the focused field while sending and enabling it again after acceptance. Parent/background tap-to-focus/dismiss gestures can also conflict. Design the outgoing receipt separately from the editable next draft, without replaying uncertain submissions or deleting new typing.
- Potential implementation shape: keep Codable ComposerDraft persistence value, introduce a stable leaf-observable composer state with debounced off-main serialized writes and explicit flush before sends/background. Avoid invalidating timeline on each text change. Preserve IDs, photos, reply/task refs and receipt recovery. No code for this redesign has been written yet.
- Existing settings source is `ConnectionView` plus `PreferencesSections`, currently one flat form. Real editable fields are nickname, appearance, color, motion, theme, detailedReplies, progressUpdates, customInstructions. Model settings are in ComposerSettingsView. Security/pairing remains in ConnectionView. Current PWA task cards are implemented in `web/src/components/work-summary.tsx`.

### Latest physical confirmation

Build 38 phone UI capture (`Evidence/phone-live-host.xcresult` on Mac) displayed the actual current main Tot conversation about the user's draft-data report and the user's own ongoing unsent draft. This is not fixture content. Leave that draft intact. The test failed later trying to tap Tasks while the user was actively interacting with the device. Stop phone automation while the user is using it; use dedicated simulators for development, then authorized reinstall and bounded phone acceptance. Send probes have been stopped except the newest keyboard request authorizes a necessary safe probe.

### Performance baseline setup

A read-only physical Time Profiler attach was attempted with `xcrun xctrace record --template "Time Profiler" --device iPhone --attach Tot --time-limit 20s ...`. Instruments timed out waiting for the device to boot, exit 13. No trace was obtained, no performance numbers are claimed, and no phone UI or draft was changed. A dedicated simulator connected to the real host is the fallback profiling target. A source/artifact baseline snapshot is retained on the Mac at `~/Developer/Tot-iOS-baseline38`; this is not a Git worktree and is separate from running services and the user's old TotNative directory.

The send focus issue is directly explained by the field's `.disabled(!editable)` while `draft.pending != nil`. The planned correction preserves the stable outgoing submission and allows a separate next draft without disabling/re-enabling the focused editor or clearing newly typed text on acknowledgement. Parent focus/dismiss gestures will be narrowed so sending does not trigger conflicting focus changes.


## Build 39 review build

Checkout `/home/hapwi/github/tot`, branch `feat/native-ios`, base `8edb6ddf6879d5b87e293d337c5e11ad59d48a80`. No production service or Trainer Journal changes. The host remains its installed alpha.37 artifact. The app uses that host, not a separate T3 backend. Previous investigation/planned sections above are historical; the implementation below supersedes them.

Included changes:

- Separate observable editor state and a durable exact outgoing receipt. Acknowledgement preserves subsequent typing. The editor stays enabled while sending. Old pending recovery records migrate without replay. Atomic protected draft writes are debounced and serialized off the main actor, with monotonic revisions and explicit recovery writes before submission.
- Decode large HTTP projections off the main actor. Index work/activity and cache transcript rows once per host change. Coalesce streamed text projection updates. Native recycling List cells keep asynchronous Markdown heights out of the former lazy-stack estimation path.
- EnrichedMarkdown native core 0.4.0, exact revision `52ae77e1ab738443034be6268c24a77d541d23bc`, MIT and md4c notices included. No React Native. Core streams through a stable native text view with background rendering and superseded-input coalescing. Semantic fonts/colors, selection, native code copy and scrolling remain enabled. Local task-list toggling is disabled because it would not persist host state. Optional math/syntax products are not linked.
- A bounded native TextEditor handles long text and caret scrolling. Explicit keyboard dismissal replaces competing ancestor tap gestures. Photo/Files/image paste and native PNG/JPEG/HEIC/file transfers use normal authenticated host uploads; file reads and image preparation run off the main actor. The attachment popover explains available actions.
- Real task cards above the composer open details and retain task-reference actions. The native header has a neutral settings icon and an accessible Workers route. No historical tasks or holds were deleted.
- Full-height sectioned settings preserve actual host preferences and security. Appearance, Companion, Conversation, Model and Connection pages use native navigation/toggles. Saves patch only that page's fields. Model options continue to honor the host's catalog, active-turn and approval gates.
- Full-screen native WebKit browser with address entry, close/back/forward/reload, control hiding, safe areas and keyboard behavior. Default WebKit storage persists website sessions separately from Tot credentials. Explicit HTTP addresses and confirmation for another HTTP host; unsupported schemes/downloads remain blocked. Localhost guidance does not rewrite addresses or expose/start a server.

Root causes and focused evidence:

- Original Release trace on real host data included 150 messages, approximately 51k text characters, 2,513 work records and 5,653 activity entries. Repeated full activity sorting dominated app work. One post-change trace confirms indexed access removes that repeated getter path; no speedup percentage or statistically repeated benchmark claim is made.
- The old focused field was disabled whenever a submission became pending. One authorized live-host keyboard/Markdown probe confirmed keyboard presence throughout send and preserved subsequent typing. Its native reply rendered bold text, a list and a Swift code block. No additional send probe was used for later navigation retries.
- Native Transferable's generic image import failed a real PNG import check. Explicit PNG/JPEG/HEIC representations fixed it. PNG data and local-file copying checks pass. A real UI clipboard PNG upload/removal check passed and preserved the existing simulator draft; the native Files picker opened and cancelled.
- Geometry logging found an unused empty `safeAreaBar` consuming the transcript viewport, with 511pt top + 363pt composer insets on an 874pt surface and a 0pt container. It was removed. Release testing also exposed asynchronous LazyVStack row-estimation blanks, so the transcript now uses native recycling List cells. Diagnostic app logging was removed.
- The actual installed desktop/PWA main conversation and source at the shipped commit were inspected. The native navigation retains tasks, decisions and workers. Desktop-only provider installation and remote browser control are not copied into phone workflows. The PWA settings overlay did not finish loading during its browser inspection; native settings were organized from actual supported preferences.

Executed current checks and installation evidence are appended below after final acceptance. Private XCResult/trace/screenshot files are in the ignored Mac Evidence directory. Public source contains no device identifiers, credentials or user screenshots.

Known platform limits:

- Physical cross-app screenshot dragging requires an OS drag gesture that XCUI cannot synthesize end to end. The production transfer path is implemented and PNG/file import plus real image-paste/upload/removal are tested. Do not claim the physical gesture was verified without a direct device check.
- Website cookies persist inside Tot's WebKit store. Existing Safari/desktop sign-in cookies are not copied. The reachable existing dashboard is a live site, not a confirmed development preview. Testing reaches its real sign-in page without entering credentials or sending a login email. Extensions, arbitrary downloads, external-app schemes and some sign-in popups need a full browser. No native-browser parity claim.
- Worker inspection uses supported foreground reads. Push notifications, arbitrary host-file editing, provider installation and native rendering of Tot HTML/video presentations remain unsupported.


## Build 40 refinements

Build 39 was installed and launched successfully on the phone. Its physical UI check loaded the real conversation and authenticated Connected state, then stopped on a test locator that tried Done while still inside Connection. The corrected test uses native back navigation first. The phone's original draft was not edited in that run.

The following supersede build 39 presentation:

- The live host was idle in its main coordinator while one Tot-owned project worker ran. None of the last 150 durable messages was a literal Working/Thinking message. The standalone iOS WorkingLine incorrectly used a broad running flag that included project workers. It and status-only reasoning entries were removed from the main transcript; streamed replies and public tool/progress activity remain. The actual current PWA showed Working in Tot above the composer, without a duplicate idle-chat line.
- Project cards now follow `web/src/lib/chat/background-activity.ts`, grouping real agents by exact project/environment. Only eligible active or explicitly resumable work appears. Generic held/stopped/stale tasks remain in Tasks. Verified questions keep attention, and the Decisions dock is independent. Cards open native thread lists and expose exact-run scoped pause/resume with confirmation. No pause/resume operation was executed in verification, because it would affect live work. Confirmation/cancel and visibility are tested.
- Both supplied reference JPEGs were inspected locally. A custom SwiftUI Layout keeps the same editor when switching between the one-row idle glass pill and expanded editor/control rows. The plus is left, the placeholder is left-aligned, and only supported model/settings/send controls are present. No voice feature was added. Empty/short scrolling is disabled; long content scrolls at the maximum height. There is no close-composer icon or keyboard accessory close control. Native interactive keyboard dismissal and VoiceOver escape are preserved.
- The browser is standalone, with desktop-style URL-or-search input and Brave Search as the default. Bare public sites use HTTPS; localhost/host-port rules match desktop. Private reachable Tailscale addresses are supported without forwarding Tot credentials. Tests include actual dashboard content, Google, Tailscale and a stricter Brave query-field assertion to prove the search document rendered. An earlier 3-second Brave screenshot still showed the previous document, so address-only assertions were not counted as search-rendering proof.

Native SwiftUI owns the application. EnrichedMarkdown 0.4.0 is the standalone Swift package with UIKit/TextKit rendering and C++ md4c parsing. WebKit renders websites. No React Native runtime or app target was added.


## Current review build 42 (supersedes earlier presentation and delivery notes)

Source checkout `/home/hapwi/github/tot`, branch `feat/native-ios`, base `8edb6ddf6879d5b87e293d337c5e11ad59d48a80`. The native app targets the existing Tot host and its supported API. No production service, separate T3 target, or Trainer Journal changes. Source delivery and final check receipts are recorded below when complete.

Latest fixes:

- Desktop `web/src/components/chat/timeline.tsx:directTimelineRows` accepts only actionable notices as inline activity. Native saved and streamed activity now share the approval/input/error type whitelist. Internal tools, reasoning and orchestration labels are excluded by event provenance; genuine user/assistant text is untouched. Regression cases include exactly `worker t3 thread send`, `t3 worker send`, and `worker_t3_thread_send`. The real host had 268 reported historical tool rows among 5,685 activity entries; all 268 are excluded by the desktop rule, while its 150-message window is unchanged. Project activity cards and pending decisions remain independent.
- Sending previously held the global busy indicator through a full state/history refresh after HTTP acceptance. It also used an asynchronous Markdown footer for pending text. It now inserts a native user bubble synchronously with a stable ID, saves the protected exact receipt before dispatch, and releases delivery UI on HTTP acceptance. State reconciliation replaces that same ID without a second bubble. Receipt acknowledgement preserves subsequent typing; failures retain the exact retry payload. Two explicitly recognizable harmless probes were sent, with no tool/task/file/permission changes requested. The first was accepted once and got its matching reply 2.548 seconds later by host timestamps; its UI test hit XCTest's 128-character locator limit. The corrected second probe passed: local insertion <1ms, dispatch 29ms, HTTP receipt 1462ms, XCTest bubble observation 1577ms, matching reply observed at 6488ms. The latter timings are single-run automation observations, not frame-render measurements or a statistical speedup claim. No further live messages were sent.
- Composer uses one native width-constrained UITextView, TextKit measurement independent of current viewport, genuine overflow indicators, caret reveal after resize, and explicit focus-request edges. Long words wrap. UIKit interactive keyboard dismissal and keyboard-layout-guide dismissal padding replace the visible grip and threshold close gesture. A slow drag recording shows progressive keyboard and composer movement, followed by collapse with draft retained. Native selection is left to UIKit. The XCTest drag must begin with zero press duration; a short long-press was interpreted as text interaction rather than the intended pan.
- Browser controls are compact top glass surfaces, without a bottom bar, duplicate Browser title or host row. Page mode keeps a small exit/show-controls strip above the document, never floating over webpage content. Brave search, ordinary HTTPS, reachable Tailscale addresses, back/forward/reload, explicit close, persistent WebKit cookies, safe scheme handling and Tot-auth isolation remain.
- The small accessibility screen exposed the SDK's fixed default paragraph/table line heights. Native theme line heights now scale with Dynamic Type. Message action hit targets are 44 points; project label widths/lines adapt at accessibility sizes.

T3 source comparison (read only, commit `a24ec905c8157f1ef6114639ff614617d98f10e9`):

| Area | Concrete T3 source | Native Tot decision |
| --- | --- | --- |
| Send | `state/threadOutboxDelivery.ts` confirms durable enqueue before dispatch; `ThreadDetailScreen.tsx` publishes optimistically | Stable-ID local bubble, protected recovery before HTTP, separate receipt and history refresh |
| Keyboard | T3 explicitly blurs editor and dismisses keyboard after send | Preserve requested focus instead; native interactive downward dismissal is a separate user gesture |
| Editor | `modules/t3-composer-editor/ios/T3ComposerEditorView.swift` uses UITextView, bounds-based fitting and caret reveal after layout | Native UITextView with width tracking, bounded measured height and post-layout caret reveal |
| Rendering | `native/EnrichedMarkdownText.tsx` memoizes styling/transforms around RN Enriched Markdown | Standalone Swift SDK 0.4.0, exact revision and licenses bundled; no React Native runtime |
| Scrolling | `ThreadFeed.tsx` uses recycled KeyboardAwareLegendList, stable row types, explicit end-follow and reader anchors | Native recycling List, cached rows/indexes, background decode and coalesced streaming; respect a reader who scrolls away |
| Visibility | T3 technical/project feeds retain grouped activity and agent attribution | Tot main conversation follows Tot desktop's stricter canonical main-chat notice rule |
| Browser | `BrowserPreviewRouteScreen.tsx` streams and controls a remote server browser | Local iPhone WebKit browser, its own cookies and phone network reachability; no remote-session parity claim |

Only source was inspected for T3 mobile; no claim of launching a T3 mobile binary. Native Tot screens were inspected. Apple keyboard API reference: https://developer.apple.com/documentation/uikit/uikeyboardlayoutguide/keyboarddismisspadding .

Installation: signed build 42 passed codesign verification and installed through devicectl without uninstalling or clearing data. Its launch attempt and physical UI check were blocked by a locked iPhone. Xcode reported “Unlock iPhone to Continue.” The blocked UI wait was stopped; user was asked to unlock, durable needs-input receipt `7a8f4e48acc422efdd0ccd7b2118e149`. Build 41 had previously launched and restored real paired host data. Do not equate installation of 42 with verified launch of 42.

Verification limitations: cross-app physical screenshot drag is not automated; actual image paste/upload/removal and native PNG/file transfer representations are covered. Real pause/resume and approvals are not executed against ongoing work; visibility and confirmation/cancel are checked. Website sessions are separate from Safari/desktop/native pairing. Localhost means the phone. The accessibility simulator's known `PrimaryFlowTests` sample draft was backed up before starting from an empty editor because its Select All menu was not reliably exposed to XCTest at XXXL; this does not establish that menu interaction as verified. Its original draft is restored after the check. No phone draft was overwritten.


### Final focused checks and durable evidence

Commands run from the shared checkout unless prefixed with SSH. Native command IDs identify actual command-execution records, not tool-cell IDs. Mac logs, xcresults and traces live under `~/Developer/Tot-iOS-20261031/Evidence/`; copies in checkout `apps/native/Evidence/` are ignored and are not shipped in the app.

| Executed command | Outcome | Native command item |
| --- | --- | --- |
| `node apps/native/Tests/check-contract.mjs .` | Passed: 13 API calls, pairing scopes, appearances and accents | final item recorded in the structured handoff |
| `ssh mac 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh'` | Passed, including exact internal-tool aliases, saved/live filtering, genuine user text, draft receipts, browser addresses and PNG/file transfers | `turn-item:provider:codex:native-item:exec-6d33ccf6-2bf3-4283-afc4-945a0bf3210c` |
| `TOT_TEST_CONFIGURATION=Release TOT_TEST_SEND_PROBE=1 TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testDeliveryLatency node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' review41-live-send-2` | Passed, 35.140s; real-host timing above | `turn-item:provider:codex:native-item:exec-76a32807-1acf-42bf-aa29-7e94c613d9ef` |
| `TOT_TEST_CONFIGURATION=Release TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testReviewBuild node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' review41-complete-flows-2` | Passed, 147.979s; real history, long draft/relaunch, tasks/workers, settings and browser | `turn-item:provider:codex:native-item:exec-7e6f643f-cb66-422a-80ce-70488e98d5f2` |
| `TOT_TEST_CONFIGURATION=Debug TOT_TEST_VISUAL_ONLY=1 TOT_TEST_TEXT_CATEGORY=UICTContentSizeCategoryAccessibilityXXXL TOT_TEST_APPEARANCE=light TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testReviewBuild node apps/native/Tools/verify-ui-host.mjs 'Tot Compact Review' review42-accessible-settings-browser` | Passed, 105.479s; small/light/XXXL settings sections, back, actual native switches, connection, real sites and worker area; no draft replacement | `turn-item:provider:codex:native-item:exec-778be921-7d3f-401f-866a-9bb9e41d99b2` |
| `TOT_TEST_CONFIGURATION=Debug TOT_TEST_TEXT_CATEGORY=UICTContentSizeCategoryAccessibilityXXXL TOT_TEST_APPEARANCE=light TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testKeyboardLayout node apps/native/Tools/verify-ui-host.mjs 'Tot Compact Review' review42-accessible-native-drag` | Passed, 20.525s; native keyboard drag, existing multiline draft, visible transcript and unchanged draft through dismissal | `turn-item:provider:codex:native-item:exec-a49d9361-958a-4358-8335-4baa5fbf1362` |
| `TOT_TEST_CONFIGURATION=Release TOT_UI_TEST_FILTER=TotUITests/PerformanceFlowTests/testLiveHistoryEditingAndScrolling node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' review42-live-performance` | Passed, 43.132s; real long history, typing, eight swipes, Time Profiler exit 0 | `turn-item:provider:codex:native-item:exec-ae42296d-d530-4335-9f07-8c0039235915` |
| `TOT_TEST_CONFIGURATION=Release TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testAttachmentImport node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' review42-real-attachment` | Passed, 25.589s; actual image paste/upload/removal, preserved draft, native Files picker | `turn-item:provider:codex:native-item:exec-18a6e648-e230-41b1-9daa-844097ec831e` |
| `ssh mac 'xcrun devicectl device install app --device iPhone ~/Developer/Tot-iOS-20261031/DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app --json-output /tmp/tot-phone-review42-install.json > /tmp/tot-phone-review42-install.log 2>&1'` | Passed, data-preserving update | `turn-item:provider:codex:native-item:exec-bc1e64ca-ba7b-45c7-b817-5a230102a15a` |
| `ssh mac 'xcrun devicectl device info apps --device iPhone --filter "bundleIdentifier == '\''dev.tot.native'\''" --json-output /tmp/tot-phone-review42-info.json > /tmp/tot-phone-review42-info.log 2>&1'` | Passed: device reports Tot / dev.tot.native / 0.6.0 / build 42 | `turn-item:provider:codex:native-item:exec-b5c6e573-4dac-4c1d-b3a9-b456e20778da` |

The signed build command ran in the logged-in Mac Terminal so the existing signing keychain could authorize signing:

```sh
cd ~/Developer/Tot-iOS-20261031
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Release -destination 'platform=iOS,name=iPhone' -derivedDataPath DerivedDataDevice -allowProvisioningUpdates build-for-testing
```

Its exit marker is `Evidence/review42-phone-final-build.exit` = 0. The native verification command checked that marker, `codesign --verify --deep --strict DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app`, and CFBundleVersion 42. Native item `turn-item:provider:codex:native-item:exec-8be8329e-439a-4278-bd67-80ef595e1105` passed. Signing/build logs are retained separately from production paths.

`python3 apps/native/Tools/verify-phone-review.py review42-phone-acceptance` did not execute its test because Xcode preflight required an unlocked phone. The waiting command was cancelled, not counted as a passing test. A final direct launch retry also failed with `SBMainWorkspace / Locked / Unable to launch dev.tot.native because the device was not, or could not be, unlocked`. Phone launch/interaction verification of build 42 remains unfinished. Installation and the installed build number are independently verified.

Earlier failed attempts remain recorded: stale reasoning-filter expectations were updated to match the canonical desktop rule; the first send UI locator exceeded XCTest's limit; nonzero press duration exercised text interaction instead of native keyboard panning; XXXL Select All was not exposed to the UI harness; and a combined-flow settings assertion ran immediately after dismissing another sheet. Final focused settings/browser and native keyboard runs above pass. XXXL Select All is still explicitly unverified. No claim that every historical UI test passed.

The dedicated compact simulator’s exact original draft was restored from its backup using the current app container. Temporary simulator pairing grants created by completed tests were revoked. The device pairing and phone draft were retained.

Durable visual proof: `tot-proof:93441f1b827c4f45c18e12fc888c097270576c84` contains the handle-free keyboard motion recording and real Google browser screen. Reporting receipts include progress `b35c9950f0bc854088a88fea47c9d1bc` and needs-input `7a8f4e48acc422efdd0ccd7b2118e149`. Some earlier reporting requests returned HTTP 422 (overlength or missing question field); valid later reports and this proof were saved. A report grants no approval and does not complete this task.


### Source delivery status

PR: https://github.com/hapwi/tot/pull/284 . Primary implementation commit: `bb1f217803bf30bca6a3df2fbcb39ccaa77e28e6`. The PR is linked to this bound worker thread. GitHub's “Milestone and focused harness” check did not start: its annotation says “The job was not started because an Actions budget is preventing further use.” The run has zero executed steps: https://github.com/hapwi/tot/actions/runs/41198540663 . `gh pr checks 284` returns failure for that infrastructure block. The PR remains open and unmerged; no check bypass, billing change, tag or production activation was attempted.

An additional focused Release browser check passed in 38.266 seconds:

```sh
TOT_TEST_CONFIGURATION=Release TOT_UI_TEST_FILTER=TotUITests/ReviewBuildTests/testBrowserSearch node apps/native/Tools/verify-ui-host.mjs 'Tot Standard Review' review42-browser-controls
```

It verifies actual Brave query rendering, expanded-page exit controls, restoration of the address field, Google navigation, back/forward/reload and close. Screens were inspected; controls reserve space above the page and there is no bottom bar. This test-only follow-up does not change the installed app's implementation. The exact final PR head, native item IDs and final delivery status are saved locally in `apps/native/Evidence/FINAL-HANDOFF.md` and the durable handoff report.
