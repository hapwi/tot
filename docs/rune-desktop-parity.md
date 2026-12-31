# Rune desktop port

The reference desktop is Tot 0.79.0 at `bd6b75f048253c39066da85532098329ceca1bd6`. Its desktop shell lives in `desktop/`, and most of its interaction design lives in `web/src/components/`. Tot 0.80.0 shipped the first Rune desktop. The table tracks the follow-up work. A row in this table is not a release receipt.

| Workflow | Native port | Acceptance check |
| --- | --- | --- |
| Window chrome | Sidebar, switcher, Usage and changed-project inventory | Hide and show the sidebar beside the Mac window controls. Open either utility with the sidebar closed. Choose a changed project and open its diff. |
| Work area | Project and browser pages share one strip. Chat and Work area can share the window. Expand and restore keep the active page. | Type a draft, open Work area, expand, switch pages and restore. Verify panel bounds and draft on return. |
| Mini Chat | Movable, collapsible main chat within Work area | Open from a project chat with a live browser page. Type in Mini Chat, move it over the page, collapse it and return to the original conversation. |
| Browser | Embedded Chromium browser, start page, address bar, browser commands, persistent favorites and history | Open two pages, navigate back and forward, switch projects and return. Check clipping, zoom, downloads and page tools on each supported platform. |
| Projects | Files, diffs, branches, changelogs, Brief, pull requests and configured workspace previews | Open the same file from Files and Changes. Open PR detail, referenced lines and a project preview. Check permissions for actions that write to the repository. |
| Decisions | Coordinator and workers retain actual prompt text and options. The client tracks its own submissions. | Render a question outside the recent history window. Submit deliberately, refresh during submission and check offline recovery. |
| Composer | Photos/files, delivery receipts, model and model options, saved prompts, replies and turn controls | Send through a delayed host while background reads are occupied. Change effort without disturbing another option. Save and restore a draft and its attachments. Reply to an exact message. |
| Setup and updates | Native themed setup with the Tot orb, pairing, Desktop Updates and host Updates | Open a first-run window, pair to an existing host and update a scratch install through Settings. Verify old-to-new and rollback paths for the packaged binary. |

## Verification for the 0.81.0 candidate

- The released 0.80.0 Linux app opened Settings with Ctrl+, while its sidebar gear was hidden. Its Updates page offered a desktop release check. On the 0.81.0 Mac candidate, AppKit exposed both Settings and Check for Updates in the Tot menu.
- The native GTK browser kept page state when floating and returning a page. A white fixture showed rounded bottom corners before and after resizing. The Mac WKWebView layer reported an 11-point radius and clipping on all four corners. The locked Mac console prevented a screen capture of the composited web page.
- The annotation fixture saved a PNG and attached it to the selected draft. A loopback fixture verified that the enabled WebKit content filter suppressed a listed tracker while allowing an unlisted image.
- A headless Rune fixture sent attachments after a failed attempt using the same message ID and uploaded files. A thread-switch check recovered previously loaded messages and the older-page cursor. Native decision fixtures covered draft recovery, offline state, real options and host-reported historical submissions.
- The iPhone candidate compiled for a physical device and passed code-signature verification. A disposable host verified the version and pinned host identity in an iPhone-style update request.

## Requesting desktop and project workflows

- Messages from a paired desktop carry its window identity. Project and file requests check that the intended view opened. Agent browser commands are bound to a specific device and tab. Taking control pauses those commands.
- Project and worker attachments in Tot-owned history can be downloaded. Worker follow-ups accept files alone and preserve the attachment order on retry.
- Project files support opening in their own tab, live refresh, local Markdown media and source-line links. Protected Brief documents open inside Work area. Source and diff views support wrapping and syntax highlighting.

## Additional platform checks

- Inspect Mac gestures, Mini Chat and native page clipping on an unlocked display.
- Check video picture-in-picture on a machine with a working media pipeline and exercise sign-in with a test account.
- Check terminal and simulator tools against the selected host and its available devices.
- Exercise the final release candidate through the installed-app updater. Release and installation are recorded separately.
