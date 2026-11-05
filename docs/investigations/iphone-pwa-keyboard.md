# iPhone PWA keyboard investigation

The supplied screenshot shows the composer footer behind the native keyboard accessory. It does not show a blank keyboard. No device session, device telemetry, iOS version or keyboard identity was supplied. No phone interactions, installs, restarts or settings changes were performed.

## App findings and change

The WebKit standalone shell is absolute, while the viewport hook used layout-relative offsets and repeatedly called `scrollTo(0, 0)` during native focus scrolling. Absolute elements require document-relative positions. The hook now records `scrollY + offsetTop` separately for that shell. Fixed portal dialogs retain layout-relative offsets. The shell keeps the same containing block and editor node through focus changes. No accessory height or device-specific keyboard dimensions are guessed.

The hook also removed keyboard bounds immediately on focusout even while the visual viewport remained reduced. It now retains an already-open keyboard frame until the viewport expands. Unfocused startup/resume measurements still cannot initiate a keyboard frame. Existing safe-area handling, draft persistence, editor behavior and conversation scrolling are unchanged. Resting document-scroll cleanup remains separate from active keyboard handling.

Two regression cases failed before the change. The focused hook and geometry suite passes afterward. These tests run the hook with synthetic viewport events. They do not establish that the supplied screenshot's exact device behavior is fixed.

The read-only T3 reference's `apps/web/src/lib/softwareKeyboard.ts` observes visual viewport changes and avoids forcing virtual keyboard overlay mode. Tot retains its own shell and backend contracts. No upstream code was copied.

## Blank or disappearing keyboard

The viewport hook does not call blur, focus, remount the editor or change its editability. Its forced scroll behavior was a competing layout action, but there is no captured event sequence proving it dismissed the native keyboard. Correcting those coordinates does not establish a fix for a blank native keyboard.

Tot's composers retain their editor during normal updates. Explicit user actions can transfer focus to model/settings dialogs, attachments or other controls. The direct composer also temporarily sets readOnly while a submission is busy. That is a separate possible dismissal trigger during sending, not evidence of the reported intermittent failure. Submission locking was not changed without a matching reproduction.

WebKit has historical reports of missing keyboards in installed PWAs, including failures after switching apps. They demonstrate that browser/platform presentation failures are possible, not that this phone has one. Apple's keyboard-extension documentation describes restrictions for secure and phone fields; this composer is an ordinary textarea. Neither that documentation nor this screenshot identifies a third-party keyboard failure.

A device check should record whether the textarea remains the active, connected, editable element when the keyboard disappears, whether focus moved to an expected control, and the visual viewport height, offsetTop, scale and document scroll position. Capture only geometry and focus metadata, not draft contents. A retained editable focus with missing native keys requires further platform investigation. Lost focus or changed editability requires tracing the app action first.

## Remaining device acceptance

With the user's permission, test the actual installed iPhone PWA and identify its build, iOS version and keyboard. Check repeated focus/dismissal, multiline drafts, send, toolbar/dialog focus, background/resume and portrait/landscape. Confirm the full footer sits above the accessory, drafts and selection survive, older conversation scrolling stays usable and settings controls remain accessible. Compare Safari and the system keyboard only with permission. Do not reset settings, reinstall the PWA or discard a draft as a diagnostic shortcut.

## Sources consulted

- [CSSOM View visual viewport specification](https://drafts.csswg.org/cssom-view/#the-visualviewport-interface) defines layout-relative offsetTop and document-relative pageTop.
- [WebKit 254868](https://bugs.webkit.org/show_bug.cgi?id=254868) reports standalone viewport-fit height issues.
- [WebKit 217754](https://bugs.webkit.org/show_bug.cgi?id=217754) reports safe-area-inset-bottom remaining set with the keyboard.
- [WebKit 235243](https://bugs.webkit.org/show_bug.cgi?id=235243) reports missing keyboards after switching PWAs.
- [WebKit 279904](https://bugs.webkit.org/show_bug.cgi?id=279904) reports installed-app keyboard presentation failures on iOS 18.
- [Apple custom keyboard documentation](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/CustomKeyboard.html) describes keyboard extension limits.

Reports from other versions and devices are context, not a confirmed root cause for this user.
