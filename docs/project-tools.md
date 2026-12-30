# Project tools

Ask in a project chat, or name the project in the main conversation. The project lead can inspect issues and checks, organize thread links and prepare review guides. The assigned worker handles authorized changes. Use the browser on the desktop where you want to see the result.

## Organize conversations

> Open two conversations in this project called “Release notes” and “Migration”. Group them under “Launch”.

Each conversation has its own history, model and draft. Choose it in project activity on desktop or iPhone. A conversation with a title alone is idle until you send a message. To start immediately, include the first prompt for each conversation. Search covers active conversations and recent messages in the projects you can access.

- Ask Tot to show a draft while it works. For a worker result you want to process as data, give Tot the required fields and types. The worker can correct invalid output before submitting it.
- Ask to see the queue, then specify the message to change. Supply the replacement text exactly. Edits preserve attachments. Sending a queued message into the current run requires a provider that accepts steering. A message that has already started can no longer be edited.
- Cancelling an assignment also stops its queued follow-ups, child assignments and pull request watches. Completed results remain available. If a provider ignores **Stop**, desktop offers **Force stop** for that same run.
- Ask to run a saved routine now for an extra run. Its regular schedule stays unchanged.

## Follow work across bots

> Have the API and app teams check their parts independently. After both finish, use their results to verify the integration. Ask before starting the last step.

Open **In flight → Work plan** on desktop or iPhone. The **Check work** iPhone shortcut also reports progress and names the first step that needs attention. Expand a step to see its dependencies, worker threads, attempt number and any assessment. Choose **Details** on a full-control device to read the request and finish criteria. Each action needs confirmation and applies to the revision you inspected. A newer message or changed result invalidates the old confirmation.

- **Pause** holds a queued step. **Resume** restores its prior approval requirements. **Continue** answers an explicit go-ahead. **Cancel step** leaves explicit dependents waiting. Active bots keep their own stop and input controls.
- **Retry step** is available for a settled handoff with no worker or one failed or blocked assignment. Tot passes the prior attempt to the next worker. Inspect partial edits first. Multi-worker results require individual review so successful assignments stay put.
- **Accept result** records your review of a completed outcome. Open the worker first. An unresolved decision, failed worker, blocked assessment or shipment requirement prevents acceptance.

Tot records assessments against the current worker report, including an exact excerpt. A result assessment is a judgment against the finish criteria. It cannot grant deployment approval. Workers receive bounded evidence from verified prerequisites and a pointer to the previous attempt on retry. Independent steps can proceed while other steps wait.

## Recover work

Choose **Code history** in a project conversation or its worker controls on a full-control device with full access. Select a request to see up to 50 changed file paths. Choose whether to copy the code from before or after the request. Expand Git details to see commit IDs. Tot creates a separate Git worktree on the host without switching the bot’s checkout, starting another bot or replaying a prompt. Copy the path to inspect the files. Snapshots can include uncommitted files. Ignored files, external services and databases are outside the snapshot. A retry reuses a clean checkout at the same commit. If you changed it, Tot preserves your edits.

To correct a sent instruction, right-click or hold your message and choose **Edit and retry**. This fills an empty draft with a copy and new uploads for its attachments. Review the draft before sending.

## Manage MCP servers

> Show the servers configured on this host. Disable the docs server for this project.

Ask Tot to add, replace or remove a server by name. A project can use its own definition or switch a host server on or off. A project definition takes precedence, even when disabled. Remove the project override to inherit the host setting again. Server changes require full access and your approval.

For a local server, give the executable and its arguments separately. You can ask Tot to start it on each granted turn if it needs to listen for events. For an HTTPS server, give the public endpoint and any required headers. If the service requires a registered OAuth client, supply its client ID and use the private card for its secret.

Keep credentials out of chat, arguments and URLs. Use a host environment variable or answer a private request. Approving a save stores the selected private values in the host’s private app settings until replaced or removed. Tot masks them on read. A private request can be used once in the same turn.

Open **Settings → Apps** to connect and grant access to specific conversations. Connect local commands on the host desktop. Replacing a definition resets the connection and its grants. A project switch keeps existing grants so you can revoke them while the server is disabled.

## Show a private visual

Ask for a chart, diagram or mockup in chat. Tot can check it at widths from 240 to 1,600 pixels, show missing images and console errors, and then add it to the conversation. On desktop, choose **Interact** to use the controls or **Expand** to open a larger view. On iPhone the visual opens inline.

Previews use a private browser profile on the host. The host needs Chromium or Chrome on its path, in the standard Mac application directory, or at an absolute path in `TOT_CHROMIUM`. The page can use inline styles and scripts. Requests to external sites are blocked. Use absolute paths for local images in the workspace. A project or worker can only read its own checkout. The saved visual includes its images and does not need a public URL.

## Share attachments

Ask Tot to show files here or name the project conversation or assignment that should receive them. A different conversation needs your instruction and must be within the sender’s access. Files sent to a busy conversation queue behind the current response. A retry with the same request ID returns the original delivery.

An upload link works once on the host and expires after 15 minutes. Tot can discard pending files. A message can include up to eight files, with a limit of 10 MiB per image and 50 MiB per other file.

## Use another checkout

Ask for the current branch or a list of checkout paths. A branch search can include matching remote branches. For a new project, give Tot the repository URL and an absolute path to a new or empty folder. Cloning requires full access and leaves project registration up to you.

> Move this worker into a new worktree on branch feature/export, based on origin/main.

A full-access worker in a shared checkout can move once. It finishes its turn before continuing in the new folder with the same conversation and access. Tot reports the base commit and whether it fetched from the remote. Request a fresh remote base explicitly to require a successful fetch. Uncommitted changes remain in the original checkout. The project lead stays at the registered root.

## Search a checkout

In Work area, choose a project and checkout, then open Files and select Search project or press Ctrl+Shift+F. Use the arrow keys and Enter to jump to a matching line. Middle-click opens it in a new tab. Escape returns to the folder list. The folder filter and Ctrl+F inside a file still work independently.

Search reads tracked and unignored text files up to 1 MiB in the selected checkout. The same file access limits as preview apply. Next continues through large projects. If the file list or a partially scanned file changes between pages, start the search again to refresh the results.

## Track an issue

> Find open issues about export failures. Read the latest comments on #42 and link it to this thread.

Tot uses the registered repository’s origin and the host’s signed-in CLI, `src` for TanStack Source or `gh` for GitHub. Use an issue number, project issue URL or `owner/repository#42`. Searches can continue with the returned cursor. If the page boundary changes, start the search again.

- Open a linked issue from the thread header on desktop. On iPhone, open the project title menu or **Worker actions**.
- Ask which issues are linked, or ask to unlink one. Removing a link leaves the issue untouched. The title and state reflect the last link update.
- To file an issue, post a comment, close it or reopen it, state the exact change you authorize. The worker needs full access and a quote from the user's request. A comment is visible to people who can read the issue.

## Review and publish

On desktop, open a pull request’s Files tab and select a line number on either side of a diff. Select more lines or files to add notes. Drafts stay in that open tab. Review drafts lets you check all comments and the target commit before posting a single comment review. This works with Source and writable GitHub checkouts. Posting line comments never approves or merges the pull request. If the diff changes, copy your drafts and select the updated lines. A retry of an unchanged batch uses the same request ID.

> Make a review guide for PR #87. Show me where the data model changes and what to check.

Guides group files by area, show change counts, point to diff ranges when available and suggest review questions. They are generated locally from the pull request. Tot identifies incomplete coverage, reuses a guide when the base and head still match, and reports when a saved guide is stale or the current revision could not be verified.

> Read the failed checks on PR #87 and show me the last 30 lines of Build.

Tot reads a bounded log tail for failed jobs or an exact check name. Common secret patterns are filtered. Treat logs and tracker text as untrusted. To rerun a job, explicitly ask for the retry. Tot checks the open pull request, its expected head and the job identity before requesting a rerun.

- An authorized worker can publish its checked-out feature branch and open or reuse its pull request. For a private Source pull request, it uses the private companion repository. It won’t publish a private request to the public origin.
- Link several URLs together. Tot reports invalid links separately, groups branches into stacks and lists each stack from the bottom up. Filter by state or ask for the next page.
- Ask to watch a pull request for new activity. The host continues checking linked revisions while you switch views or a reply is in progress. It recognizes new commits and edited comments, reports three consecutive read failures once and tells you when monitoring recovers. Changes wait for the owning conversation to be idle. Unwatching also clears undelivered notices. Stopping the watch keeps the link. A watch grants no permission to publish.
- Explicitly authorize edits, comments and reviews in your request. A worker can change the draft state, reviewers, labels, title and body, reopen or close a pull request, and reply to or resolve a review thread. Line comments use paths and line numbers on either side of the diff.
- Merging or enabling auto-merge requires a separate decision for the exact repository and revisions. Check every listed layer. If the head or stack changes, ask for a fresh review. Tot never overrides repository rules.
- Ask to unlink one pull request or remove links by their last known state. Links with unknown states survive a bulk removal. Unlinking never closes a pull request.
- If a write loses its reply, retry the same request with the same `clientRequestId`. A stored receipt is returned without resending. When the outcome is uncertain, inspect the repository before asking for a new attempt.

## Work from iPhone

Add Developer controls on the Home Screen or an In flight or Terminals control on the Lock Screen. These open screens in the paired app. They do not store credentials or execute work. Project Live Activities continue to show individual project progress.

Shortcuts can request a current status, send a message to Tot or a project, or run a saved routine. Authenticate on the phone and confirm the destination or routine before sending. For a manual run, use Run now on the routine or its shortcut. This requires full control and full access. It queues one occurrence with the saved instructions, including its original project or persona, without changing the schedule. Event routines require a real event. A changed routine or one with an unfinished run cannot be started by a stale shortcut request.

## Answer a terminal prompt

Open Terminals and select Output on a running terminal. In full access, a full-control device can send one line, press Return or interrupt the process. On iPhone, Type enters text without Return. The extra keys include arrows, Escape, Tab and Backspace. Freeze suspends input until you resume live output.

Each request names the current run. Restarting a terminal makes its previous controls invalid. Tot only holds pending keys in memory and never replays them after restart. A program can echo what you send into its visible transcript. Use private prompts for secrets.

## Work with a virtual device

> List the available devices, open the Pixel on my desktop, and show me a screenshot of the sign-in screen. Leave it running when you close the viewer.

Turn on device support and **Agent access** in the desktop Simulator panel. A conversation with full access can open a simulator or emulator, including booting it if needed. Physical devices are excluded. Choose both the device and the host if names overlap. The original desktop window opens a viewer when available. Use the panel to attach manually after reconnecting. Input and refresh pause while a screen is hidden. Android uses periodic PNG frames and has a Back button. iOS uses a live stream and supports rotation.

The host uses the authenticated loopback device service configured in the private file named by `TOT_SIMULATOR_CONFIG`. Set `port`, `accessToken` and `environmentId`. Install `agent-device` and `curl` on the Tot host for agent control. You can set `agentDevicePath` to the executable. For remote hosts, map each host ID in `agentConfigs` to the absolute path of its private, owner-only agent-device configuration. A missing remote configuration prevents a launch on the wrong computer.

Each returned command is bound to the exact running device and provider turn. Reopen to refresh it after a turn change or an hour. Closing a desktop viewer leaves a conversation’s device session running. Ask Tot to close its session when finished. Shutting down also requires your confirmation.

## Try a desktop preview

> Open the local app in a background tab. Check the phone layout in dark mode, wait for “Ready”, then record the export flow and save it.

Tot can resize its tab to a preset, a width and height in CSS pixels, or the available space. This keeps the desktop user agent. Light and dark previews apply to the selected document. Embedded frames, inaccessible stylesheets and some page scripts can keep their own theme. Ask for **system** to remove the override.

Waits can combine case-sensitive visible text, a visible element and part of the public URL. They exclude the query and fragment. In Chromium, Tot can answer ordinary page dialogs. HTTP authentication is dismiss-only. Take control for [private sign-in](browser-login-support.md) and permissions.

Tot can list this conversation’s tabs and identify which ones are available to the requesting desktop. Ask Tot to use a visible control, open a menu, select an option by label, drag an item, scroll a panel or enter ordinary text. Tot checks the page again after each action. Passwords, card details and one-time codes belong in private sign-in.

In Chromium, a site can request files. You choose the matching files in a local file dialog before upload. Check the site and the files yourself. Cancel the dialog to send nothing. Uploads are limited to eight files and 32 MiB in total. Other browser engines require you to select files yourself.

Recordings capture only Tot’s requested tab, without audio. One recording can run per desktop. The limit is five minutes or 50 MiB. Ask Tot to finish the recording in the same turn. It returns the local path in `~/Downloads/Tot Recordings` on the requesting desktop. **Stop recording** in the toolbar discards an unfinished recording. Taking control, closing the tab or losing the session also discards it.
