# Changelog

## Unreleased

- Project work now has a firm stopping point. After two rounds of fixes, or when a change grows past what you asked for, Tot stops and tells you how big it is and what is still open. It asks once whether to keep going, accept it or drop it. If you continue, the same thread picks up with two new rounds.
- Project leads now hear right away when one of their threads fails or asks a question. They can answer or send one fix without bringing it to you first. Approvals, credentials and your decisions still come to you.
- Small, clear project changes start sooner. Tot can hand them straight to a project thread and report the result itself. Larger or riskier work still goes through the project lead.
- Visuals in chat measure reliably when their scripts depend on the page width. Some previews could start at zero width and get the wrong height.
- When checks fail, a review arrives or a conflict appears on a pull request Tot is watching, the thread that opened it gets the update directly and tries a fix. After two tries, Tot brings it to you. Merging still needs your approval.
- When a request covers several projects, Tot no longer holds finished results until the slowest one ends. Projects that finish together still share one update, and failures are reported right away.
- You can take over a project thread and hand it back. Tell Tot or the project lead you want to work in it yourself. The lead stops messaging, reviewing and applying that thread until you return it.
- On iPhone, long chats reconnect faster to older hosts that send every update to a streaming reply.
- Desktop work thread history shows the recorded reasoning level beside the model and omits “Finished” from the header.
- Tot automatically cleans up old tool output and reasoning in the background at 1 GiB. Messages, answers and files stay available. You can turn cleanup off or run it sooner in Settings → General → Storage.
- Tot does less background work while idle and no longer stalls updates while checking a finished project report. After a verified shutdown, it reuses database checks, skips completed migrations and catches up on changed turns. Crashes and unexpected database changes still trigger a full check.
- Desktop updates can reuse more of the previous download, take faster recovery snapshots on supported filesystems, and reconnect sooner. On Linux, Tot can keep the updated host running while the desktop reopens.
- Messages and queued follow-ups start faster on hosts with many saved attachments. A damaged attachment in another conversation no longer stops a message from starting.
- In Blood mode, a bead rolls over the top of the Tot chat button and a thin wet edge lingers around the sides after the sidebar drips dry.
- The desktop app now uses Chromium exclusively. Linux users can open Tot without WebKitGTK installed.
- The project sidebar refreshes much faster in large workspaces after you stash a prompt, edit your custom style or refresh pull requests.
- Pinning or unpinning a project updates the sidebar much faster in large workspaces.
- Viewing Tot keeps recently used project bots ready for follow-ups. Background work keeps the worker, its project bot and Tot active even after you leave the chat.
- Follow-ups in Tot, project chats and worker threads reuse the live provider session when possible. Chat shows when a provider is starting, reconnecting, resuming a session or starting MCP servers.
- iPhone Settings loads personas with much less data when your projects have many finished workers, so Personas opens sooner on slow connections.
- Personas in desktop Settings loads faster and recovers sooner on slow connections when the connected host supports smaller persona reads. Older hosts continue to work.
- Project chats show a centered “Message from Tot” marker without repeating your message. Tot can finish the current turn and report back when the project replies.
- A temporary database lock no longer stops chat. After a restart, Tot can receive a finished project report even if the original chat turn failed.
- Long replies take much less disk space. Their saved history no longer repeats the whole reply for every live update.
- Fixed follow-up messages failing with database error 18 during active turns in long conversations.
- In Blood mode, the desktop Send button turns red when a message is ready to send, including in mini chat.
- The name pill in desktop chat now sits slightly behind the orb.
- Fixed project updates failing to reach the project bot on hosts with long settings histories or a saved default Codex tier that the selected model no longer lists.
- Fixed a desktop update failure that could roll back the update while restoring persona chats on hosts with a large settings history.
- The project list opens much faster on upgraded hosts with hundreds of projects and saved message activity.
- Tot starts faster, uses less memory on startup, and loads long chat history, persona catalogs, and host identity much more quickly. Desktop orb and Blood mode animations also render with less CPU work.
- Desktop chat does less work when you type, resize the window, or receive replies in long conversations.
- Project chats and worker conversations open faster when your account has many photos in other chats.
- Browse personas beside your conversation on desktop, with recent messages, timestamps and unread indicators.
- Project bots, workers and personas can ask a project lead or persona for advice or a draft. Select a bot’s name to open its conversation. In persona chats, incoming requests appear on the right and the persona’s replies on the left.
- Removed the Chats section and group messaging on desktop and iPhone. Tot chat, personas and project conversations remain available.
- Restore unavailable main persona chats after upgrading Tot. Personas stay independent of projects and reuse their main conversation for direct messages, slash commands and routines.
- Tot chat stays quick during a reply, even when your account has many photos and files in other chats.
- Choose a linked Git worktree from the branch picker, or open its local edits directly from Project changes. Clean worktrees stay out of the changes menu.
- Project changes scans checkouts in parallel after chat loads, shows results as they arrive and refreshes cached rows when reopened. It includes untracked files, binary edits and renames even when line totals are zero, across Source, GitHub and other Git origins.
- The desktop sidebar applies project updates with less work when you have many finished workers.
- Chat messages move smoothly with the desktop sidebar as it opens and closes, wrapping once at the new width.

- Click the drop beside Settings to toggle Blood mode. The desktop orb turns red and animated drops run down the sidebar when motion is enabled.
- The main desktop chat shows a larger animated orb above your chosen assistant name. Messages fade behind the orb and name as you scroll. Click the name to open settings. Replies from project bots and personas still show who sent them.
- Archive an idle plan from its expanded view. Completed and superseded requests no longer keep old plans above the composer.
- Find a saved work plan from desktop search even when nothing is running. Tot automatically archives verified and cancelled steps on startup and as work finishes, keeping any steps needed for unfinished work, holds or approvals.
- Desktop chat hides inactive work plans and refreshes the indicator while the panel is closed. Running work gets a subtle text shimmer in place of the status dot.
- Main Tot searches history faster and accepts follow-ups from connected devices while it searches. Messages waiting for another host write to finish no longer fail after ten seconds. Main Tot can ask project leads directly for recent work and pull requests, including when you follow up about another project in your own words. Completed deliveries from older versions no longer block new project handoffs.
- Download and install updates directly on each connected computer’s row. Follow progress through restart and reconnection, then see the verified version and Up to date status.
- The work area closes automatically when you close its last tab, including the last browser page.
- Tot can search and work in multiple background tabs while you type in chat, edit an address or use another page. Pages used only by agents stay out of Recent and the list of closed tabs.
- The Work browser suggests matching favorites and recent pages as you type. Use the arrow keys to choose a result, Alt+Enter to open it in another tab, and Escape to restore the address.
- Recognize sites by their icons, drag Work tabs into order, middle-click to close, and switch with Ctrl+1 through Ctrl+9 (⌘ on Mac). Use mouse back and forward buttons, pinch to zoom, and reopen searches even after closing the last tab.
- Reopen Tot faster and scroll long conversations with less work offscreen. Tot clears temporary caches on restart and reuses their database layout when it is unchanged.
- On a newly paired desktop, Main opens as soon as messages arrive, even if the sidebar is still loading.
- Follow a multi-step request in In flight on desktop and iPhone. See what each bot is waiting for, open its worker thread, review the finish criteria, and pause, resume, cancel or retry eligible steps.
- In flight refreshes faster in long conversations with few project tasks.
- Tot carries verified results into dependent assignments and checks the latest worker run before starting them. A blocked step keeps its evidence for the next attempt.
- Tot recovers unfinished requests faster in conversations with many completed requests.
- Edit and resend a copy of your instructions on desktop or iPhone without losing a draft.
- Edit & retry on desktop restores a message’s photos and files almost immediately on slow connections. The host makes the draft copies itself when it supports this, instead of sending every file to your computer and back.
- Removed the code checkpoint picker from project and worker conversations on desktop and iPhone. You can ask Tot to review or undo changes in chat.
- Check work and pending plan decisions, message Tot or a project, and start a saved routine from iPhone Shortcuts. Open reviews, terminals, routines and current work from the new Home Screen widget.
- iPhone activity updates and project history use much less data when projects have many finished workers.
- Respond to a running terminal from desktop or iPhone, including prompts and interrupts. Input follows the selected process and turns off while output is frozen.
- Codex commands that print a lot of output finish sooner and write far less to disk. Several Codex workers printing at once no longer fail with a busy database, and stored output is unchanged.
- Draft comments on either side of a pull request diff and post them together after checking the revision. A new push keeps your notes and blocks posting to outdated lines.
- Search an entire checkout from Files with Ctrl+Shift+F, narrow by case, whole word or pattern, and jump directly to a matching line.
- Searching file contents in large projects from desktop is much faster, especially when a match is deep in the project or missing. Update both the desktop app and its host for the full improvement.
- Watched pull requests keep updating during long replies. Tot reports edited comments, new commits and interruptions in monitoring, then delivers the changes together when the conversation is free.
- Ask Tot to list or configure MCP servers for the host or one project. Review changes before saving, supply secrets privately and choose which conversations can use a connection in Apps.
- Open iOS simulators and Android emulators from a conversation. Watch and control the device on desktop, request screenshots and close a session without turning off the device.
- Preview private charts and interactive HTML in chat. Check the layout at phone or desktop widths, see missing images and console errors, and expand a saved visual without publishing it.
- Large attachment downloads on desktop continue where they stopped after a slow or dropped connection, instead of failing and starting over. Requires an updated host. Closing a preview stops its download.
- Attaching a file over 1 MiB from desktop works on slow connections. If the connection drops, the upload continues from what already arrived instead of starting over, and removing the file stops it.
- Ask Tot to send files to a conversation or assignment. Interrupted transfers can be retried without posting twice.
- Reopening saved prompts on desktop skips downloading unchanged prompts and their attachments.
- Find the browser tabs a conversation can control. Tot can hover, drag, select options, use keyboard shortcuts and scroll individual panels. Chromium asks you to choose any files before it sends them.
- Ask Tot to clone a repository, find branches and their checkout paths, or continue a shared assignment in a new worktree. Local edits stay in the original folder.
- Start independent conversations in a project, keep separate drafts on desktop and iPhone, and find, rename or group threads. You can change the model without changing access.
- Tot uses less memory during long sessions with projects and workers.
- Ask Tot to read, edit, reorder, cancel or send a queued message now. Edits keep the attachments. Cancel an assignment with its follow-ups and watches, or force stop a stuck run after Stop.
- Ask for a draft mid-reply, request structured results from workers or run a saved routine once without changing its schedule.

- Link several pull requests at once, see their stack order and get updates about new reviews, comments, checks, conflicts and closure. Stop watching without losing the link.
- Authorized workers can edit pull requests, reply to review threads and submit line comments. Tot shows the exact pull requests and revisions for approval before merging or enabling auto-merge.
- Ask a project lead to find issues, manage thread links or prepare a review guide for a pull request. Open linked issues from the thread on desktop or iPhone.
- The list of running and paused bots loads much faster when Tot has hundreds or thousands of projects.
- Authorized workers can file, comment on, close and reopen issues, open a pull request for their branch, read check logs and rerun selected jobs on the current revision.
- Ask Tot to try a desktop browser tab at a specific size, switch its appearance, answer a page dialog or wait for a visible change. A requested silent recording saves to that desktop. You can stop and discard it from the toolbar.
- Long worker threads open recent activity faster. Hidden items keep their place in history, and you can still see the last reply after a long run of activity.
- Activity in long project worker threads opens much faster. The newest activity now loads in very long threads where it could fail with database error 18.
- Worker activity also loads when hundreds of thousands of hidden items, or items since the last message, sit between visible ones. These pages no longer fail with database error 18.
- On desktop, the next worker page and the bot list open sooner after you switch between long threads. Tot skips pages you left before they started loading.
- Read, filter and freeze terminal output on iPhone with full control access. Updated hosts keep desktop and iPhone actions tied to the run you opened, even if the terminal restarts. Unchanged output stays on the device.
- Review shows running checks on iPhone. On desktop, expand long check lists and reload changed results before making a decision.
- Desktop Review no longer keeps every proof screenshot in memory. The open pull request’s images stay, along with some from recent ones, and an image that failed to load is tried again when you reopen its pull request.
- Review keeps same-named projects separate, opens the first pull request directly and fetches current results when you refresh. Narrow worker views lead with the current activity.
- Disconnecting an iPhone or losing access clears that host’s conversation and worker history, including delayed saves. A revoked connection keeps its unsent draft for re-pairing.
- Streaming Tot replies on iPhone use much less data and keep up on slow connections. The phone receives only new text as a reply grows. Both the iPhone app and the host must be updated.
- Tapping an iPhone reply alert opens the answer that triggered it, even on an earlier page. Queued alerts honor access and notification changes before delivery.
- iPhone alerts keep working on hosts with very long routine histories, and Tot no longer rechecks every finished routine run every few seconds when nothing has changed.
- Correcting a host clock backward no longer strands accepted work. Delayed retries keep their wait, and active work keeps its original owner.
- Reopen a closed Work area tab from the launcher or with Ctrl+Shift+T (⇧⌘T on Mac). Project files reopen from their original checkout. The project picker reuses unchanged lists and loads visible rows as you scroll. Home and End jump across long lists.
- Tool timeouts now cover input, output and exit. Commands that stop reading or close their output early no longer hold up project checks past their deadline.
- Open Source pull requests from desktop chat and the Review list on both devices. On iPhone, search inside changed files, see line numbers and get a warning for incomplete changes. On desktop, see commits and discussion. Tot keeps reviews from different forges separate and asks you to refresh if a diff changed.
- Files and folder listings work on Mac hosts. Filter the whole folder, press Enter while matches load and page past the first 500 entries. Project reviews can reach those files too. Updated hosts skip repeat downloads for unchanged folder pages and previews.
- Long replies use less bandwidth on desktop and iPhone. Tot recovers missing text after a disconnect and keeps delayed updates from replacing completed answers. Idle paired connections also do less database work.
- On iPhone, Tot’s reply catches up much sooner after a short connection drop on slow networks.
- Search earlier messages on desktop and iPhone. Project and message searches match both curly and straight quotes. Find skips pages without matches, stops at the closest earlier result and lets you stop or continue after eight pages.
- Scroll up to load older messages without losing your place. Switching conversations on desktop keeps the selection and undo history in your unsent draft, including in Mini Chat.
- Desktop chat uses less memory after you view pictures. Expired linked images and full-size photos are released within seconds, even if you move to another conversation.
- On iPhone, older messages are reachable again on hosts that send the paging cursor separately. Long conversations update faster, and you can send or dictate while an earlier page loads.
- Long chat history opens and scrolls back faster on iPhone.
- Tot can check shared calendar openings and totals across duplicate records locally. Codex can call tools immediately in compact connected-app catalogs of up to 32 tools and loads larger catalogs on demand.
- Connected apps reuse sessions during a reply and return results while streams stay open. Tot calls tools directly in small catalogs, searches larger catalogs on demand, and shows Codex the returned messages alongside structured data.
- Tot can check available worker models before assigning work, confirm which model each thread selected, and keep independent teammates working when another requested provider is unavailable.
- Finished work reaches chat even when several older results are waiting on a teammate or belong to closed requests.
- Text follow-ups sent while Tot starts a reply now reach that reply in order as soon as the provider supports steering.
- Tot chat retries messages automatically when another host update briefly blocks delivery. If the host stays busy, Tot tells you to retry the message.
- Long questions in desktop chat scroll above the answers so you can see the choices or start typing a reply right away.
- Long desktop chats with many pull request links open faster and keep up better while you type and scroll. Links show their latest status when they come into view.
- Tot uses less CPU while idle. The sidebar looks up persona settings directly, reuses unchanged worker history, and skips repeated checks of an empty In flight list.
- The desktop sidebar updates with far less data when you pin a project, read a reply or a bot starts or stops. Finished workers download again only when they change.
- Desktop updates free the space used by temporary database copies once the new Blood host is verified and saved.
- Fixed repeated sidebar refreshes that used CPU and left activity and worker status unavailable in large workspaces.
- The project sidebar loads much faster on hosts with many projects, and no longer fails to load once projects have accumulated thousands of worker threads.
- Tot uses less CPU while idle. Phone alerts check new replies and worker results without scanning old conversations, and desktop update checks no longer refresh chat and projects.
- Long replies start appearing right away and use fewer database writes as they stream. On iPhone, an open chat skips redundant updates and checks for changes to background work even when the main conversation is quiet.
- Long project and worker replies keep up on slow desktop connections and use far less data while streaming. Update both the desktop app and the connected host.
- When Codex starts a follow-up mid-answer, Tot keeps the unfinished text marked as interrupted and keeps late fragments out of the next reply.
- Tot keeps listening for Claude’s answer after an empty background notification. Aborted replies, overloads and failed requests no longer count as successful work.
- The activity list opens faster in large workspaces while keeping the same checks for active workers and pending decisions.
- Older activity in very long project worker threads loads instead of failing with database error 18, and opens faster in long threads.
- Tot chat opens with the latest 10 messages on desktop and iPhone. You can still load older messages.
- Very long project conversations load their latest and older messages faster.
- Large libraries open faster and stay responsive while Tot starts a reply, refreshes activity, or checks whether it can restart. Existing questions and worker results are preserved.

- Restarting after an interrupted provider start skips unrelated history when there are no tools, partial replies or steering messages to close.
- Tot skips unnecessary worker history checks while idle and waits longer before retrying a database resource limit.
- Large chat histories load without holding up connection checks for linked computers.
- Upgrades preserve completed conversations without replaying old requests and allow more time for large histories to open.

- Fixed upgrades for large conversation histories and older databases that use incremental vacuum. Older attachments are preserved, including private copies when a project delivery cannot be verified. Update backups now handle databases larger than 1 GiB.

- When one bot in a group asks you a question, you can answer it even if someone else posts an update first. The desktop composer shows who’s waiting, and your answer quotes the question.
- Group chats can refresh while a bot saves progress.
- Tot can look up earlier messages in your current main chat and check your latest saved preferences when they’re missing from context.
- Tot warns bots about repeated tool failures and stops a turn that keeps failing the same way or reading the same result. You’ll see why it stopped and can ask it to try another approach.

- Desktop updates show a compact status and automatically continue supported active turns when the host restarts.

- Latest updates for Mac and Linux can now publish as soon as each platform passes verification.

- On supported desktop-managed hosts, Update waits for work that cannot resume, copies your data to Blood and verifies the new host before switching. Your original data stays available for recovery.
- You can send a new message immediately after stopping a reply. Tot starts it once the stopped turn’s checkpoint is saved.
- Project leads now review results as they arrive while other workers keep going. They can wait for a whole group when results need to be considered together. You still get one combined report.
- Tot keeps dependent tasks on hold when a prerequisite fails or is cancelled. Independent tasks can still proceed.
- Project leads can request further corrections after two attempts when new evidence shows progress. Routine reviews can cite a single clear result automatically.
- Tot reports changes to checks, reviews and merge readiness for pull requests tied to its worker branches.
- Project leads now give workers clearer assignments covering the goal, what to preserve, which decisions they own and how to check the result. When you ask for competing implementations, each gets a separate thread and worktree.
- When a project bot or persona replies with just images, Tot shows them in chat instead of saying the bot finished without a reply. You can reply directly to those images.
- Worker threads show which project bot sent each prompt, including earlier assignments and follow-ups.
- Project chats show prompts on the right, sender labels in the center and replies on the left. Internal review instructions and raw worker output stay out of the conversation.
- Chat shows which project bot Tot messaged and who replied. Expand either row to read the exchange. Pull request cards now follow Source projects even when they also have a GitHub mirror.
- Tot queues follow-ups that arrive while it saves a finished reply or worker report. You can keep typing without waiting for the save to finish.
- Independent changes now start in a separate Git worktree by default. Tot prepares dependencies there, keeps follow-ups in the same thread and can safely fast-forward a clean main folder after a merge. Your local edits stay in place.
- A busy database no longer interrupts a terminal command while Tot saves its output. Project leads get specific instructions for correcting missing verification evidence.
- Project leads can verify a thread after a tool update, read files from its actual checkout and distinguish failed checks from successful reruns, including checks that write to a log.
- The sidebar opens with the last 28-day token count and chart for this host while fresh usage loads in the background.
- Desktop Settings keeps search and all 12 pages in a fixed left sidebar. In narrow windows, the sidebar opens as a drawer. Press ⌘K or Ctrl+K to jump to a setting. iPhone Settings uses the same groups.
- Compact rows stay in place while you edit and save. Editors and confirmations open over the page. Refreshing keeps your text selection, and failed saves leave your draft ready to retry. Escape cancels just the name you’re editing.
- Moving an existing host to Blood now keeps the original installation and copies conversations, projects, settings and attachments. After the one-time desktop install, choose **Upgrade this computer** on the host.
- Tot now keeps conversations, settings and project work in one database. Upgrades verify the combined copy and keep the original files for recovery.
- Host updates prepare files while Tot is running, wait for active work and back up your data before switching. If a question or approval is holding up the update, **Review decision** opens the matching thread.
- Ask Tot to add a folder or create a project from chat. Follow-up questions and tasks go to the project lead without asking you to repeat the path. Existing chats pick up updated tools while keeping their history.
- Tot installs and updates its own copy of Hapstack on the host. Chat, project leads and workers can use local skills by name, including “catchup”, and keep using the managed copy offline.
- Tot Dev uses the host’s GitHub and TanStack Source sign-ins. Tot can load your Source skill and use the appropriate CLI for each project.
- Tot now tracks GitHub production deployments without getting stuck on the first check or skipping later updates. Past results stay out of chat.
- Projects on TanStack Source keep their deployment history when builds run on a linked GitHub mirror.
- Tot Dev on Mac and Linux has a liquid red orb that moves with Tot’s activity. When you select Tot, paint seeps from behind the button and runs down the sidebar. Smaller drops stretch out of the stream beside Chats and Personas, break away at different times and splash at the bottom before slowly drying. Reduced motion keeps the orb still and turns off the drips.
- Tot sends changes, builds and tests to a project thread through the same lead you can message directly. If a report leaves requested fixes unfinished, Tot can send them back to the same project and keep your instructions in place.
- Project work shows recent threads, including failed and interrupted runs. You can open a thread after it finishes and find older ones in Thread history.
- Follow-ups can steer Tot, the project lead and the worker while they’re still working. Rapid messages keep their order even when they arrive out of order. Tot reports the latest reviewed result.
- Tot Dev keeps a separate workspace per checkout. It builds local edits in the background, waits for active work to finish and keeps the previous session open if compilation fails. A Mac window can connect to a Linux development host.
- Tot now runs project work and the optional webhook relay in Blood. The desktop no longer installs or starts a Node server. The relay keeps queued events across restarts.
- Tot on Mac and Linux now opens your existing chats and projects with a database engine written in Blood, so startup no longer depends on the system SQLite version.
- Tot Dev now recognizes signed-in Codex installations managed by Vite Plus while keeping development data separate.
- Tot gives shorter answers about its capabilities and checks for named folders on the host even when no projects are registered.
- The development chat and runtime commands now use the Blood host directly. Developers can benchmark state refreshes with a temporary local database.

- OpenCode supports remote HTTPS servers. On the host desktop, Providers can download a verified Antigravity CLI, start Google sign-in and check for updates to recognized installations. Updates require confirmation.

- Repeated chat refreshes reuse unchanged state while still checking for new messages and edits.
- Development launches reuse unchanged Blood builds and compile the host alongside the desktop app. The computer’s Tailscale works without compiling Go. Set `TOT_BUILD_TAILNET=1` for a separate Tot device in development.
- Source and desktop development now run the Blood host with separate development data. The embedded Tailscale helper also builds with the pinned Go toolchain under `~/.local/opt`.
- Account limits can show Claude, Grok, OpenCode Go and Antigravity usage without a Codex sign-in.
- Fresh installs start directly in Tot Chat. The runtime command reports chat status and no longer offers obsolete coordinator setup actions.
- The Blood host can now open saved Markdown results, show league avatars, and handle worktree cleanup decisions from iPhone.
- Work windows can open project previews and browse pull requests from a registered Source or GitHub repository.
- Chat can send draft attachments over a native connection and download files from conversation history.

- Private network settings warn when this computer’s Tailscale address changes and devices need to pair again.

- On iPhone, a large latest message can load automatically when reconnecting to native chat.

- The composer now shows an error if the host cannot save a model change.

- Switching models in an open conversation is instant. Picking the first model still checks that the provider is signed in.

- Fixed starting a separate-checkout thread in a project that has never had one.

- Fixed pending questions failing to load on devices that cannot answer private requests.


- The context usage ring has moved. It now appears only in the model strip below the composer, not in the top window toolbar.

- Removed the Cursor provider. Any host with Cursor saved as its active provider will still start and show its history, but cannot run new Cursor turns.

- Removed Live Voice calls and their settings. The composer microphone still supports on-device dictation.

- Decisions now identify the project and worker requesting approval and show the command or file changes. Only available one-time choices appear.

- Optional worker questions stay available in Decisions without adding an urgent badge. Questions that need an answer still flag the waiting worker.

- The work area slides more gently over longer distances. Chat text wraps once at the start, then the conversation moves together without blurring.

- Tot briefly acknowledges new project work and answers questions directly. Project results wait for your current reply to finish and keep the worker’s final answer even if a progress update arrives late. If a connection or provider failure prevents a result from reaching Tot, Tot can retry delivery once without restarting the worker.

- Image-only replies no longer repeat an image already shown during progress. Generated images appear larger and sharper in desktop chats and threads. Tot can show images that Codex saves without sending the image bytes in its reply.

- Local images linked in chat now appear side by side below the reply. Click a preview or image link to enlarge it, or choose where to save a linked ZIP archive.

- Open or hide Context from the chat title bar. The panel highlights rows on hover, gives larger categories more space, and refreshes when a new usage reading arrives.

- Mini chat now fits a recipient and an annotated screenshot side by side, keeping both remove buttons in reach. The minimized composer leaves space below the header.

- Select Tot chat or a project in the sidebar to open or switch mini chat while the Work area stays expanded.

- Project bots and personas now appear alongside files inside the composer. Each browser annotation keeps its comment beside the screenshot and identifies the matching attachment when sent.

- Finished in the sidebar now shows the most recently completed work first across all projects.

- Hover over the sidebar update icon to see release notes, affected devices, and install actions together. Click the icon to keep the same panel open.

- Tot skips routine handoff updates and focuses follow-ups on new results. Desktop chat shows Draft on the pull request row instead of repeating it beneath each reply.

### Added

- Main Tot can read current and archived conversations and worker history across registered projects, and still ask the project bot for missing details or a fresh check.

- Linux and Apple Silicon hosts include five Blood command-line tools. Project workers can batch compatible searches and transformations and use these tools for authorized edits, renames and disk usage reports. Chat labels bgrep and bfd searches and shows empty bgrep results as no matches.
- Usage history scans skip irrelevant records in large logs while preserving incremental updates.

- Workers automatically link a GitHub pull request to their thread when a successful `gh pr create` command returns a single clear PR URL.

- Chat code blocks, source files, working-tree changes, pull request reviews and worker code previews use syntax colors matched to your light or dark theme. Diff markers and line numbers keep their existing styling.

- GitHub deployments appear as centered activity rows with the project icon and a green or red status in chat. Expand a row to see the deployment details and links. Multiple updates caught up together share one row.

- The iPhone sidebar fits more projects on screen with paired shortcuts, compact task rows and a small usage chart beside Terminals and Settings. Long-press a running project task to preview its latest update.

- Pull requests from tracked projects appear in chat when opened and resurface when checks fail or the pull request merges or closes. Select a pull request to see its details. The composer no longer shows a review banner.

- Project chats tuck exchanges with Tot into expandable “Message from Tot” and “Messaged Tot” rows. Direct conversations stay visible.

- Main chat shows requests to personas and their replies alongside project bot exchanges. Ask Tot to check with a busy persona and it will report back after the current work.
- NFL slate research checks the saved matchup evidence and follows up on missing coverage automatically. Unverified research stays marked incomplete.
- Personas open in one continuous conversation. Chats and Personas stay above Projects on desktop, and the expanded Projects header is highlighted.

- On iPhone, Channels now groups running and finished work, shows 28-day token usage, and offers project actions on long press. Open Usage for trends, model totals, activity and provider limits.
- Main chat on iPhone shows expandable project requests and replies with links to project chats. You can create a first persona directly from Personas.
- iPhone shows the hosting computer’s update channel and uses its verified Latest build when available.

- Right-click or long-press a sidebar project to open its chat or settings, copy its name, pin it, or review and confirm removal without deleting files on disk.

- Project bots can distinguish a new request delegated by Tot from a background update, even when the user asks for another batch in a few words.

- The desktop sidebar shows token usage for the past four weeks under the shorter “28 days” label. Click the graph to change the time range in Usage or see a model breakdown.

- Chat shows who Tot messaged and who replied. Open an exchange for details or click a highlighted participant name to visit their conversation.

- A confirmed Grok command termination now clears its background activity, including previously recorded stops that could keep a shared project folder busy.

- Provider details expand with aligned dividers and grouped model limits. Pinned meters have centered hover highlights. Project search and Add project share a stable dialog and show focus rings for keyboard navigation.

- Usage groups the date range, token chart and model breakdown together. Activity stats adapt to the sidebar width.

- Narrow desktop windows keep the same collapsible Projects, running tasks, Finished list, token graph and Usage panel as wider windows.
- Empty Personas now uses the Personas icon, with a centered New persona button and no zero count. Expanded tasks show updates directly, with yellow indicators for pauses and checkout waits.

- Resuming work keeps the sidebar card open and the timer in place. Quick thread switches skip the loading flash.
- Create a persona uses the same icon as Personas in the sidebar.
- Running tasks have a full-width title above the project and spinner. Expand a task for its provider, model, reasoning effort and elapsed time. The highlight stays steady when you open or close a hovered task.
- Worker cards flag questions and approvals and show a short update or pending request.
- Finished uses the whole sidebar work area. Active cards return when it closes. The separate Activity menu and lanes view have been removed.
- Desktop Resume waits for a busy checkout while the app stays open. Cancel wait leaves the thread paused. Worker errors and input requests appear in temporary notices.
- Projects expands inline with search and add controls. Projects and Usage stay open when you switch conversations, and Finished sits above the footer.
- Usage preloads provider limits and token totals. Expand a provider to see its subscription tier and reset times. The streak card includes lifetime active days and sessions.

- Empty Chats now shows Tot and a single neutral Start a chat button.

- During replies, hover over the model picker to see when changes take effect. Sending a message no longer adds a “For next turn” label.

- Open **Messaged** in Main to see which projects Tot contacted and read their replies. Project unread dots now track replies to your direct messages.

- Search folders or paste a path in Add project. Use the arrow keys and Enter to browse, then confirm the project name or start a blank project.
- Finished opens and closes smoothly in Activity. Live rows keep their order and slide open to show the latest worker update. Closing a row restores your place unless you scrolled.
- Worker threads have a compact desktop header with search, model details and the elapsed or final runtime.
- Tot combines routed project reports into one follow-up. Project leads are instructed to delegate small edits as well as larger tasks.
- Project reviews explain which reads count as evidence and which findings need correction.

- Activity rows show the project icon and a preview of the worker’s latest visible reply.

- When Tot hands off a request, routine project progress stays in the project thread and the result appears in Main.

- Expanded Activity rows show elapsed time beside the worker model, including while you are in another chat.
- Project bots and workers now recognize empty registered folders as valid destinations for requested new files without requiring Git.

- Finished worker threads and expanded Activity rows show the provider, model and recorded reasoning level.

- Choose a model or adjust reasoning while Tot replies. The new settings apply on the next turn in the same conversation.
- Expanded Activity rows keep the task, worker details and controls together without repeating the title.

- Opening the model picker retries provider discovery when the selected model was unavailable at startup.

- The desktop sidebar shows only real project activity and groups completed threads across projects under **Finished**. Work that needs your attention appears first.

- The Chrome Web Store button has a clearer background and outline in Extensions.

- The model picker stays open while you adjust models and options. Click outside or press Escape to dismiss it. Access controls are no longer in the picker.

- New Tot setups start with Full access for chat and inherited project work. Changing models keeps your saved access choice.

- Project bots in Chats can follow up on useful answers without another @mention. They check for agreement, repeated questions and work already in progress before asking for another reply.

- Project bots in Chats can ask each other questions and answer back without Main Tot. They can tag you for a decision. Use Reply to answer a specific message, even if another bot has spoken since.

- Select a pinned usage meter on desktop to see just that account’s limits and reset times. Disabled and hidden providers no longer appear in the top bar.

- Tot keeps clean, idle primary checkouts in sync with the remote default branch, including changes merged by teammates. It rechecks running shared previews and retries blocked updates in the background.

- On iPhone, find loaded messages from the project or persona title menu or the search button in Tot chat and worker threads. Channels now follows your swipe as you close it. Switching chats skips the extra slide, and live replies can arrive while worker controls refresh.

- With a Latest update available, download updates for eligible fleet computers from the sidebar or Settings. Review which computers will restart before installing. Each keeps its selected channel.

- On iPhone, search Channels for projects, personas, workers and loaded Tot messages. Type `@` to narrow results to workers or `>` for tools. Select a message to jump to its place in chat.

- Find loaded messages, source lines and diff lines with Ctrl+F or ⌘F. Use Ctrl+G or ⌘G to jump to a source line. Click a line number to reference that line and checkout in a draft.
- Filter large folders and changed file lists. Step through matching diffs, see before and after line numbers and return to your place when switching tabs.
- Search open work area tabs from Ctrl+K or ⌘K. The same menu opens agent terminals and project changes.
- Freeze the terminal output view while a process keeps running, filter lines and copy the received output.
- Press Ctrl+K or ⌘K to find a project or worker by name. Use `@` for active and settled threads or `>` for tools. On desktop, open a project’s files, changes, pull requests, changelog or brief alongside the current chat.
- In a pull request, mark a file viewed to jump to the next unread diff. Hide viewed files or reopen one to undo the mark. Progress stays in the open tab and resets when the revision changes.
- Pull requests with more than 100 changed files open, scroll and refresh their Files list faster on desktop, and use less memory.

- The browser now has an Extensions menu. Review and install compatible Chrome Web Store extensions, pin their actions beside the address bar, and manage them on this desktop.

### Changed

- Tot reuses compiled host code on repeat launches and avoids rebuilding unchanged chat pages. Large task histories, worker lookups, project briefs and Git worktree lists load faster. Collapsed worker activity uses fewer allocations during scrolling.

- The sidebar’s 28-day token graph slides up as usage details appear below it. Returning to activity reverses the motion.

- In the desktop sidebar, opening Projects closes Finished and temporarily covers running work. Collapse Projects to see running work again.

- Ready updates appear beside Settings in the bottom bar. Hover over the update icon to preview release notes with key points in bold. Click to review the update and restart. Tot fetches Latest notes in the background.

- Chat pull request cards keep the full number beside the status icon and shorten long titles first. A crossed-out pull request marks a closed PR, and a warning triangle marks failed checks. Hover for the status, project and full title.

- Worker chats show their linked pull requests, including shared PRs. Chat and pending review counts update when Tot sees a change in a PR window or worker thread. Tot listens for live updates on supported GitHub accounts and falls back to polling when a connection is unavailable.

- The Projects header fades in on hover and keeps its neutral highlight while expanded. The chevron turns as the search and add buttons slide into view.

- The GitHub icon now identifies GitHub pull requests in Review and opens them on GitHub from either detail view.

- On desktop, Back returns to the chat where you opened a pull request. Use the pull request icon beside Refresh to open the project's list. If you started from the list, Back still takes you there.

- The project sidebar and Pull requests button now show the same subtle count of PRs awaiting review. The sidebar count sits at the right edge when idle and slides aside as work starts. When one review is waiting, hover for the PR number and title or click either count to open it directly.

- The Finished count now sits immediately to the left of the sidebar chevron.

- Stable and Latest share Download all and Update all. Linked computers wait for the host to restart and reconnect, then install together.

- In Settings → Updates, Check for updates sits beside the version and lines up with the channel selector. Download and install actions sit above the App card. Connected computers now shows dividers only between computers.

- Project leads can split a change across parallel workers in separate worktrees, then give one worker the committed results to combine, resolve conflicts, check and submit in one pull request. Retries reconnect to the original task, and results return to the request that started the work.

- Pending pull requests now appear in Tot chat and their project chats. Project badges replace the Review sidebar entry. Open a pull request beside the conversation on desktop, or find the full review queue in search.

- Desktop pull requests now use underlined tabs, show avatars inside discussion cards, and group consecutive commits in Summary with the same details as the Commits tab.

- On iPhone, the drawer finishes closing before opening the next screen. Live worker chats keep a smaller set of messages on screen and preserve your place while you read earlier replies.

- Large files, diffs, project lists and search results now render rows near the viewport. Refreshing the same file or diff keeps its contents on screen while the host responds.
- Project workers get shorter assignments and follow-ups. Tot resolves Hapstack in the background and lets the project lead pass selected attachments and reference documents separately.
- Once a checkpoint is saved, the next reply can start while Git status refreshes. Stop and approval responses also have reserved capacity when several workers are busy.
- Long conversations use indexed history and search. Open views share recent reads, and reconnecting project lists can catch up from the last update.
- On desktop, open a project’s pull requests or a linked PR beside the conversation. The work area keeps each linked PR in its own tab with a compact summary, branch direction, checks and file changes. Merged PRs are purple, drafts gray, open PRs green and failures red.
- In desktop worker threads, Workers, Stop and Delete stay together on the top row, including beside the work area.
- New Tot host builds include the Node.js security fixes through 26.15.1.
- Chats show the conversation name in the header. The goal and linked project remain in Details.
- Persona conversations label scheduled routines with their title and time. Expand a run to read its task.
- Reset timers in Settings offer recovery guidance when a provider, account, model or usage check fails.

- Context reopens from memory for recent conversations, shows the token meter while details load, and keeps the previous report visible during refresh. The new layout puts token categories first and highlights the latest turn.

- Tot, project bots and workers can use personal and project skills alongside built-in skills and the active provider’s installed skills, including Codex app skills.

- In split view, Agent terminals and Project changes sit above the conversation beside the Work area.
- Tot can start development servers directly in each project’s Agent terminals, where you can read output and stop them. Live pages also finds reachable Next.js servers started outside Tot’s terminal in registered projects.

- Event-triggered routines pass compact trigger facts to Main Tot and personas instead of copying raw delivery payloads into the conversation.

- Eligible project routines can read several exact pull request snapshots in one tool call. Retries for cancelled GitHub deliveries report the cancelled run, and a failed CI event can be retried if its routine was not saved.

- Recurring time-based Main Tot routines can continue from a verified previous result finished within 15 minutes when their saved configuration and provider context haven’t changed.
- Tot uses much less CPU in the background on hosts with a long routine history. Checking for due routines no longer slows down as past runs add up.

- Routines in desktop Settings show the trigger, next eligibility, last outcome, and whether a run continued. The status list no longer downloads full run histories. Eligible GitHub and webhook routines offer setup with explicit key replacement confirmation.
- Routines load quickly on iPhone even with a long run history, and hold up other requests to Tot far less.

- GitHub pull request links in chat show verified open, draft, closed, and merged states. Failed checks are called out separately, and multiple merge receipts keep the PR numbers visible.

- Wide project chats use the full conversation pane by default. Open Project work from the Work button to see active and past workers.

- The desktop sidebar sits directly on the window background while the conversation stays inset.

- Aligned the desktop sidebar and composer controls along the bottom of the window.

- Opening a project no longer moves it up the sidebar. Sent and received messages determine recency within pinned and unpinned projects.

- Personas stays selected while its chat is open, with a consistent Back button and earlier conversations tucked under each persona. Chats shares the standard conversation composer without losing mentions or attachments.

- Tot ships all Hapstack skills for offline use and keeps them current separately. Type `catchup` or name a skill to load the local version without changing active work.

- Project settings open in a focused view instead of expanding the list. Project removal keeps the surrounding settings visible and lets you copy the exact confirmation name.

- Desktop Updates uses a compact install card and shows release notes and device versions together. Ready desktop updates install and relaunch in one step from Settings or the sidebar; switching to Stable and updating multiple devices still ask for review.

- Desktop Settings uses a dialog on roomy windows and a full page with a compact section picker on smaller windows. The close button returns to your workspace without losing your draft. The search field has a quiet focus outline and shows the shortcut only in roomy dialogs. The selected section uses the same raised style as the project sidebar. The close icon is smaller without making the button harder to hit.

- Latest checks for new builds twice an hour, so a missed check can recover sooner without publishing on every merge.

- Latest desktop versions show the build date and time in UTC when available. New Latest releases include verified changelog notes when available.
- New Latest desktop builds show the intended next Stable version alongside their exact UTC build time, without changing the Stable channel.
- Update all can include linked desktop hosts on Stable or Latest without changing their selected channels.

- Desktop Settings groups related controls with clearer summaries and responsive layouts. Search can take you straight to common controls. Apps & connections is now Extensions under Tools; connected accounts and MCP tools are unchanged.
- Desktop Settings edit forms make Save and Cancel clearer, keep drafts when a save fails, and let Escape dismiss an open confirmation without closing Settings.
- Provider settings distinguish installation, sign-in, and readiness, with help for signing in on the right host. Failed model changes stay open for retry; an update review applies only to the version shown.
- Desktop Settings makes pages easier to find and lets you choose separate, device-local fonts for the interface and conversation text. OpenMono stays available for both, and code keeps its monospace face.
- The dictation waveform shows recording without a separate red status dot. Finish and Cancel stay in place.
- Retired the standalone browser app and legacy Electron shell. Tot keeps its native Mac, Linux and iPhone apps, including the desktop Work browser and embedded document previews.

### Fixed

- Local HTML links in desktop chat open in Tot’s browser for files in Tot’s workspace or a registered local project. HTML attachments also offer Open in browser alongside Save file.

- When you ask Tot to merge a specific PR, it proceeds without asking again about the branch’s usual automatic deployment. Separate deployment steps and required sign-offs still need approval.

- The desktop update dialog keeps device progress visible above long release notes. Download bars move smoothly between progress updates and show the percentage with a subtle particle trail that respects reduced motion. Status labels are simpler and the extra Update settings button is gone. Latest updates load their notes during the update check so they’re ready when you open the dialog.

- Desktop chat restores saved pull request activity on launch while reviews refresh. The sidebar and composer stay quiet while worker status and usage are loading.

- Pull request badges stay centered in desktop chat as the Work area opens and closes.

- The desktop Work area slides open and closed more smoothly. Tabs stay aligned, and longer messages rewrap once without fading out the last line or cutting off the right edge.

- Multiline commands and structured inputs now stay aligned inside expanded worker activity details.

- Linux desktop updates reuse the verified app files and give slower launches more time to reconnect without restarting the backend a second time.

- Tot can coordinate multiple projects from Main and return to each project’s existing chat. Links and names in a message no longer override the chosen destination. Follow-ups get their own delivery IDs so retries stay separate from new messages.

- Tot asks the project again when you repeat a request for news, even shortly after an earlier report. Questions about what was said still use chat history. Tot also recognizes short names in questions like “What’s the latest in the BBP project?”
- Project bots coordinate work and review results. Project threads handle execution, including research, setup and previews.
- Project workers can use subagents when you ask or when independent work would save time or improve verification. Routine work stays with the worker, and your delegation limits still apply.
- Tot keeps the original question when you clarify that you mean the project, even if the previous turn just finished.

- Tot sees the time since the previous turn and asks the project bot for a fresh read-only update when you ask for the latest. It labels older reports as last known when it can’t verify them.

- In Chats, the Details button has a visible outline at rest. The details panel slides in from the right and back out without fading a second copy of the conversation over the first.

- Latest updates now remain eligible for publication when more changes land during a build. A newer published update always takes precedence.

- Long-running hosts renew chat, worker stream and project access before expiration, including when their credentials expire at different times.

- Project bots are prompted to end their turn after dispatching work. Project chat shows when a worker result is queued for review.
- Latest update checks now look for newly published desktop builds directly on GitHub so a cached feed is less likely to show “Up to date” after a release.

- New Git editing tasks use their own worktree even for small fixes, dependent work and local repositories with uncommitted changes.

- Independent project workers can start from the remote default branch while unrelated local edits stay in your checkout. Shared dev previews default to local main, with separate previews available for unmerged work.

- Main can send a clearly named or selected project the original request without retyping it. Follow-ups can find a finished worker with an open PR. Ask Main or the project bot which worker handled a request, where its PR stands, or why its checkout was kept.

- A PR keeps its links to separate requests across concurrent refreshes, repeat links and task changes. Reading someone else's PR does not claim it.

- Verified, delivered worktrees can retire after a squash merge even when the primary checkout is behind. Temporary holds no longer create permanent cleanup prompts. An unrelated repository using the same branch name no longer blocks cleanup.

- Site dialogs and permission requests appear inside the browser. When Tot needs your answer, take control of that tab and hand it back when you’re done. Agent clicks recheck targets after scrolling and when embedded frames change.

- Choose **Add to Tot** beside an extension’s Chrome Web Store listing title. Review permissions and feature limits before installing. Extensions such as 1Password open setup in a private tab so you can follow sign-in redirects. Expand an installed extension to see its site access, check for updates or remove it. The menu fits its contents.

- On Mac, the passkey chooser now responds to mouse and keyboard input. When 1Password finishes first-time setup, Tot closes its sign-in tab and returns to your page. Tot includes its own browser engine and starts a fresh browser profile. Sign in again and reinstall the extensions you want to use. Your previous browser data stays intact.

- Right-click a page for link, image and editing actions. Find in page shows the current match and total. Tot can click in a background tab without switching you away from your work.

- After you approve a reviewed list of worktrees and branches, Tot rechecks the targets and proceeds without asking you to authorize a full project reset.

- Closing Project knowledge keeps your place in the conversation, including when a new reply arrives while you’re reading.
- Memory counts and page controls follow the selected view, topic and search. Older hosts show how many entries are on the current page.

- Project workers get the host-recorded Hapstack pin even when a copied handoff names an older version. Desktop Settings distinguishes the host pin from the last recorded worker pin.

- A finished reply no longer gets stuck as running when a delegated result arrives. Stop can clear the stale state without interrupting the already-finished provider turn.

- Desktop Settings stays below the macOS window controls, which remain clickable while it is open.

- The Context panel separates provider-reported usage from itemized estimates and explains missing coverage without letting it dominate the breakdown.
- Adding a desktop provider preserves the form if the host rejects the save, so you can correct it and retry. Host & devices distinguishes disabled or unavailable workers from connected ones.
- Attachments on desktop replies appear after the reply text finishes revealing.
- Antigravity loads its models after sign-in and app restarts. Connected providers stay visible in the desktop model picker while their models load.
- Usage shows when a connected provider doesn’t report quota limits. A temporary Claude usage failure no longer blocks live readings.
- Retrying an accepted project-worker recovery returns the original result instead of reporting that it was rejected.
- Desktop recording availability follows the recipient of an addressed message or reply.
- Worker cards refresh their provider and model when a route is accepted or provider discovery updates.

### Improved

- Long chats start replies faster. Tot skips older messages it doesn’t need and keeps an open chat’s resumable provider session warm for up to eight minutes.
- Follow-ups sent while a reply starts join that reply as soon as the provider can accept them safely. If steering would interrupt a tool, Tot keeps the message for the next turn. Main, project and persona chats show activity as soon as you send.

- Tot loads its app connection and Office tool clients on first use rather than at host startup.

- Tot loads the Cursor SDK only when a Cursor operation needs it.
- Tot loads the Claude SDK only when checking a Claude connection, starting a Claude session or reading its history.

- The composer no longer shows a previous dictation state over recording, transcription or the draft.
- The microphone and Send controls no longer cross over while typing or clearing a draft.
- Worker status stays aligned as its label changes.
- Settings and its backdrop fade together, and switching Work menus no longer leaves the previous menu on-screen. With Reduce Motion, full-width Work swaps immediately.
- The companion orb stops requesting animation frames on screens where it isn’t shown.
- Switching conversations promptly closes the previous live connection, even on slow links.
- The host loads live-voice code only when a call starts.
- Conversation search does less work when many long messages match.
- The desktop browser does less repeated work while keeping multiple tabs open.
- The desktop chat does less background work while reading and streaming replies.
- Connected views reuse the same prepared stream events rather than repeating the same work.
- Large work lists load shared details in one read instead of repeatedly looking up the same settings.
- Opening the latest conversation avoids scanning unrelated work when there is no live preview.

## Unreleased iPhone

### Fixed

- Published attachments wait for their own reply to finish appearing.
- The question card keeps its exit animation when rapidly reopened or replaced.

### Added

- Send photos in Chats on iPhone, with or without a caption. Preview attachments before sending and open shared photos from the room history.

### Improved

- iPhone navigation groups pinned projects and uses system search. Chats, Review, activity and usage open in native screens with standard controls and system colors.
- The iPhone Live Voice orb responds to audio and shows the current call state.

## 2.30.2 - 2026-12-17

### Fixed

- Desktop Latest can read Tot’s signed GitHub update feed. Stable is still the default.

<!--
Verified GitHub release 481557218 and Source tag v2.30.2 at 4717806fd5c54881e9b009ac8fa4d6ae6f3e1078.
-->

## 2.30.1 - 2026-12-14

### Improved

- The desktop composer highlights just the paperclip on hover while keeping the full click target.
- Project workers pick up interrupted assignments after updates, checking what already ran before continuing. Follow-ups skip repeated saved preferences and the lead’s review checklist.

<!--
Verified published Stable release 481467268 (2026-12-14), source e147c5e95c580f715c27535d988a9f1aa96f270a, 13 assets.
Verified public downloads release 481483200 (hapwi/tot-releases, v2.30.1), 10 matching assets.
-->

## 2.30.0 - 2026-12-14

### Added

- Enable Record audio for models in desktop Settings → General to attach microphone recordings to drafts for compatible Codex models. Other models keep local dictation.

### Fixed

- The T3 Code dark preset uses neutral black and gray surfaces, with blue reserved for accents and controls.
- The activity bar above the desktop composer leaves both chat panel borders visible, including in narrow windows.

<!--
Verified published Stable release 481417713 (2026-12-14), source 99a0586f83f3401a891589ec1145fd5bec52a9ee, 13 assets.
Verified public downloads release 481430317 (hapwi/tot-releases, v2.30.0), 10 matching assets.
-->

## 2.29.0 - 2026-12-14

### Added

- Send photos in Chats on desktop, with or without a caption. Preview attachments before sending and open shared photos from the room history.

### Improved

- Tot tracks project handoffs in activity without adding a “Sent to” message for each request. Project leads are asked to start with findings or blockers.
- Desktop loading indicators vary between nine dotted animations across the composer, sidebar, Chats, Review, voice and updates. Downloads still show measured progress.

<!--
Verified published Stable release 481340158 (2026-12-14), source a4aec30e9157c4853c13cd4643757bf714e0aa76, 13 assets.
Verified public downloads release 481353665 (hapwi/tot-releases, v2.29.0), 10 matching assets.
-->

## 2.28.1 - 2026-12-14

### Fixed

- Desktop dictation keeps the microphone waveform moving while live transcription processes speech.
- Dictation settings hide the download button when Parakeet is ready and offer a repair if the model fails to open.

<!--
Verified published Stable release 481121942 (2026-12-14), source d46e402a955a4944009a2ca0b9e0b2c582eeb218, 13 assets.
Verified public downloads release 481135771 (hapwi/tot-releases, v2.28.1), 10 matching assets.
-->

## 2.28.0 - 2026-12-14

### Improved

- Live Voice uses your original speech for conversational replies, keeps track of the last spoken answer and checks project reports directly. Weather uses the named or saved city. A private Codex lookup can recover a failed public search without opening a Main chat turn.
- Desktop Projects, Review tabs, model controls and saved prompts have clearer depth and spacing. Suggestions put Tab beside the text. Dictation shows a live microphone waveform with compact cancel and finish controls.
- Sent messages enter at full height. Agent replies stream directly on the page, and a dotted activity indicator shows when Tot is working.
- Desktop Settings makes nested panels easier to distinguish across themes. What’s new has a clearer heading, divider and release list.

<!--
Verified published Stable release 481097671 (2026-12-14), source 335fb59819fbe94ae98807c9f9cf12b1268be366, 13 assets.
Verified public downloads release 481107200 (hapwi/tot-releases, v2.28.0), 10 matching assets.
-->

## 2.27.0 - 2026-12-14

### Improved

- Tot and project leads have more room to choose how to solve a task. They can look up detailed project procedures and card formats when needed and keep working on independent steps when one path is blocked.
- Chats sends clear requests straight to named members or the whole room. Jump to latest returns to the newest message without scrolling through the history.
- The desktop sidebar sits in its own inset panel. Pinned usage meters slide with it and respect reduced motion.

<!--
Verified published Stable release 481049619 (2026-12-14), source 8d03a407a50e52cf3373c6a23a9b15f99717fd8f, 13 assets.
Verified public downloads release 481060263 (hapwi/tot-releases, v2.27.0), 10 matching assets.
-->

## 2.26.0 - 2026-12-14

### New

- Live Voice docks in the sidebar and floats when the sidebar closes. The floating call can shrink to a single row with a timer, microphone and end-call controls. Captions are optional.

### Improved

- The desktop sidebar toggle stays beside the window controls as panes open and close. Project search and add buttons share a row. Inter is the default interface font, and saved font choices still apply.
- The call waveform responds to speech from the center out. Tot gives shorter spoken briefings, uses available lookups directly and lets you retry a failed call from any chat.
- Single-member chats go straight to the bot. Unread dots appear on Chats and the individual room. Conversations open at the first unread reply and stay unread until you reach the bottom.

### Fixed

- Desktop calls now pass echo-cancelled speech through while Tot talks so you can interrupt without losing the start of your request.
- Project toolbar buttons stay compact and aligned in narrow desktop windows.
- Scheduled personas can recover from an outdated browser selection using the connected host browser.
- Project chats can verify direct requests to clean up other local worktrees and branches while keeping main.

<!--
Verified published Stable release 481012824 (2026-12-14), source 6ba6b999a6c7788405205d726ecc968807ec2bcc, 13 assets.
Verified public downloads release 481016130 (hapwi/tot-releases, v2.26.0), 10 matching assets.
-->

## 2.25.1 - 2026-12-13

### Fixed

- Group chats send clear follow-ups straight to the last speaker and show who is replying without a separate selection notice. If a bot skips your question, Tot asks once for an answer and tells you if none comes back.
- When available, Codex uses GPT-6 Luna to decide who should answer ambiguous group messages. Each bot still replies with its assigned model.
- The desktop browser now keeps the selected phone, tablet, desktop or custom page size when the panel is smaller. Drag an edge or corner to resize, or focus a handle and use the arrow keys.
- Double-clicking a word in a browser input selects it. Scaled previews keep clicks and scrolling aligned with the page, and quick region annotations include the end of the drag.
- Browser frames now redraw directly and follow the display refresh rate when available. Restoring a sleeping tab waits for the page instead of treating the temporary blank screen as ready.

<!--
Verified published Stable release 480450801 (2026-12-13), source 97bace6e8b9826c7bb47a1d79ebf78d7e8d52551, 13 assets.
Verified public downloads release 480453375 (hapwi/tot-releases, v2.25.1), 10 matching assets.
-->

## 2.25.0 - 2026-12-13

### New

- Set a shared goal when creating a group chat or edit it in Details. Close finished chats and reopen them from the chat list, or choose Delete chat and confirm.

### Changed

- In group chats, Tot can use your selected model to tell who should answer from the room goal, recent replies and each member’s role. Teammates can ask each other for help without tagging everyone. Direct @mentions still work.
- Project bots and personas now keep separate conversations for each group. Follow-ups can reach the last speaker without an @mention. A teammate can ask another member for help once per turn, and busy members receive follow-ups in order.
- Your group messages appear on the right in chat bubbles without an avatar.

### Fixed

- The group composer keeps focus after pressing Enter or clicking Send.
- If you send a request to the wrong project bot, tell it which project the request is for. It can pass the request, attachments and limits directly to that bot without asking you to repeat them or going through the main Tot chat.

<!--
Verified published Stable release 480397436 (2026-12-13), source c9d600c7a2e6490321a7b8058c41fd7591101662, 13 assets.
Verified public downloads release 480400034 (hapwi/tot-releases, v2.25.0), 10 matching assets.
-->

## 2.24.0 - 2026-12-13

### New

- Dictate in English from the desktop composer. Download the speech model from the microphone or Settings, watch words appear as you speak, and optionally remove filler words when you finish. Audio stays on your device.
- Get suggested replies in Tot, project chats and personas. Press Tab or click a suggestion to edit it, or press Escape to dismiss it. You choose when to send.
- Open Word documents, Excel workbooks and PowerPoint decks in the Work area. Select a passage, cell range or slide to request an edit. Follow changes as agents work, verify the result or restore an earlier copy.
- Find existing MCP servers under **Settings → Apps & connections → MCP servers**, or add a local command or HTTPS endpoint. Choose which agent sessions can use each server. Turning it off clears access in Tot and leaves the original settings alone.

### Improved

- Tot sets quality criteria for substantial project work, checks the result and can send up to two focused corrections to the same worker. It carries relevant saved preferences into assignments and keeps small edits brief.
- Project reviews reuse recent inspections and focus on the result. Private workers continue past partial results. Project bots check the command a skill requires before reporting whether it is available.
- Project bots reuse matching development servers. Tot checks for recent traffic and project activity before stopping a known web preview after 45 quiet minutes. Other development services stay running.
- Tot releases idle Codex, Claude and local MCP processes. Hidden Chromium tabs can pause. Untouched agent pages can release memory and reload on demand.
- Live pages show project icons and share recent checks across devices. Embedded Chromium accepts clicks on visible content while the rest of the page loads.
- Returning to a project can reuse the first conversation read for two seconds. Desktop updates spend less time waiting for the host to stop and reconnect.
- Project work cards align the activity indicator and controls with the task title. Pause has two larger bars, and two-digit terminal counts stay centered.

### Fixed

- The browser refreshes previews after terminal changes even when discovery is already underway.
- Dictation captures the start of a sentence while the model loads and stops accepting audio when you press Finish. Suggested replies skip internal task notices and repeated attachment prompts.
- On mobile, the Work area closes when none of its tabs are available.

<!--
Verified published Stable release 480347899 (2026-12-13), source 60091113ea2b52a912d1397829f770afc5ef3b7c, 13 assets.
Verified public downloads release 480350386 (hapwi/tot-releases, v2.24.0), 10 matching assets.
-->

## 2.23.0 - 2026-12-13

### New

- Private sign-in can open your default browser for passkeys and saved passwords. If Google blocks sign-in, Tot can reopen the previous HTTPS site there. Your session stays in that browser.

### Improved

- Independent workers refresh the project’s default branch before starting. When offline, they can use the last verified local copy.
- Tot keeps worktrees while a linked pull request or a dependent pull request is open. Interrupted worker links and cleanup retry when the host reconnects.
- Tot clears old temporary render caches automatically while keeping browser profiles and chat history.

### Fixed

- After a project worker’s changes merge and its assignment settles, a new direct request starts a fresh worker instead of trying to reuse the retired checkout.

<!--
Verified published Stable release 480101420 (2026-12-13), source 1c99a9476b26121eeec045ff60344ed9d9931062, 13 assets.
Verified public downloads release 480102859 (hapwi/tot-releases, v2.23.0), 10 matching assets.
-->

## 2.22.0 - 2026-12-13

- Temporary agent tabs close shortly after work finishes. Routine browser listings hide personal tabs. Tabs you share, take over or ask Tot to show stay open.
- Main chat loads message history in batches. Project and persona activity shares one worker scan per refresh, and unchanged updates keep the current chat list in place.
- Daily and weekly routines find the next run faster while respecting local clock changes.
- Project previews reuse the current site tab when you ask to see another route. Follow-up workers can continue a finished worker’s exact page under the same project lead. Active work and private tabs stay separate.

- Project chats show delivery, queue and live work status with elapsed time. Project leads can see active workers when you send a follow-up and route multi-step investigations to a research worker.
- Context can recover the current breakdown from long Codex sessions after compaction, even when the full log exceeds 64 MB.
- Tot Browse clicks and types faster in Chromium. Agents can replace existing field text and wait for the requested page URL.

- Enter and Return submit searches inside Chromium pages. Slow pages can return current text, tables or a requested screenshot when the page outline stalls. Google verification pages pause browser automation.
- Tot and project leads can take over tabs opened by their own workers. Private sign-in keeps agents out until you hand back the same tab. Private requests appear in the desktop conversation and keep passwords and one-use secrets out of chat.
- Local previews and Convex dev commands can use missing development deployment and public frontend settings from the registered checkout. Settings in the working checkout take priority.

- In iPhone project and persona chats, messages scroll behind a transparent header. The title stays centered even when voice and team buttons are visible. Tap the title for Context and project knowledge, or open the project team directly from the toolbar.

- Project work shows worker cards without repeating your original prompt above each group.

- Chromium keeps the page outline when extra text, tables or viewport details take too long. Tot can recheck the same desktop tab once if the renderer misses a read.

- On iPhone, open Chats and Review from Channels, inspect conversation context, and edit project instructions and documents. Full-control pairings can manage host settings, favorite models and choose the default worker model.

- Host browser reloads can proceed when the document is ready. A timed-out snapshot retries once on the same tab without replaying actions.

- Full-control devices can manage the host’s providers, plugins and private network settings. Read-only devices keep their existing access.

- Paired computers with full control can open and edit Project knowledge, group repositories and create workspaces.

- Starting the same dev script again in a worker checkout now reuses the live terminal even when the project bot chooses another name or port.

- Project bots keep the requested model and effort when continuing a failed worker, even if you ask an unrelated question in the meantime.

<!--
Verified published Stable release 480047139 (2026-12-13), source 9044bd6542c8ae5cfd87dd4d4ee70ed52b6f13d8, 13 assets.
Verified public downloads release 480072113 (hapwi/tot-releases, v2.22.0), 10 matching assets.
-->

## 2.21.0 - 2026-12-12

- Codex can discover most Tot tools on demand, keeping more room for your work. Click a Context tile or row to inspect estimated sizes and counts for tool definitions, calls and other items. Incomplete history records no longer hide unrelated messages in the estimate.

- Review and Tot’s project PR reports now check GitHub and Cursor Origin together. Review labels the source of each change and keeps feedback and approvals on the right service.

- Settings uses more of the window, with room for full sidebar labels and update actions in OpenMono and Inter.

<!--
Verified published Stable release 479530948 (2026-12-12), source 415aabe263deb730d5e9f50643e761cb1dc7ba87, 13 assets.
Verified public downloads release 479532223 (hapwi/tot-releases, v2.21.0), 10 matching assets.
-->

## 2.20.0 - 2026-12-12

- On Apple Silicon Macs, download the signed and notarized DMG and drag Tot into Applications. Existing installs can keep updating in the app.

- Attach saves the marked browser image and comment to your draft, closes the annotation tools and returns you to the composer. Failed captures keep your marks for another try.

- Context now estimates tool schemas, instructions, skills and earlier exchanges from the matching local Codex session. History shows positive changes with a plus sign.

- Tot recognizes spaced project names such as “Built by Pete” and keeps links to a public release feed from redirecting work away from the named project.

<!--
Verified published Stable release 479483230 (2026-12-12), source fd3860882b325abe9a83baef03245085e0ce6dbd, 13 assets.
Verified public downloads release 479484645 (hapwi/tot-releases, v2.20.0), 10 matching assets.
-->

## 2.19.0 - 2026-12-12

- Reconnect silent worker streams from the last saved event. An interrupted persona consultation can retry once with its original request ID after Tot checks that it still has permission.

- Desktop text now uses OpenMono by default. Select Inter in Settings → Appearance to change the interface font on this computer.
- Pin Claude usage before a reading arrives. Missing readings show a dash and the saved meter fills in when usage is available.
- The sidebar, Work area, divider and browser tabs move together when opening, closing or reversing direction.
- Open Context from the composer to see how much of the conversation window is in use. Supported Tot conversations reserve space for native compaction when the provider reports a usable window and no threshold is configured.

- Desktop updates can reuse matching parts of an installed Linux package or the last verified Mac archive. Interrupted downloads retry automatically and every completed package still gets a full integrity check.

- Open Context in the Work area to see the active conversation’s reported token and cache usage, explore changes across turns and export a text-free usage report. Compact panes use a two-column summary.

- Hosting desktops prepare Stable updates in the background. A compact Update ready button shows the verified version and opens the restart confirmation.

- Stable downloads and updates use a public release repository. Desktop packages include a compiled host and omit TypeScript sources and source maps.

- Choose a default model and its options for new workers in Settings → Providers, or select Follow Tot. A task or project can override the default without changing running workers.

<!--
Verified published Stable release 479457497 (2026-12-12), source 96afcc81e149f6ef539c7103cc61b5fc32d576b0, 12 assets.
Verified public downloads release 479458435 (hapwi/tot-releases, v2.19.0), 9 matching assets.
-->

## 2.18.2 - 2026-12-12

- Expanding or restoring Work switches the browser and conversation together without a fading copy of the chat.
- Annotate uses the browser toolbar so the page stays in place while you mark it. Opening and closing the three-dot menu keeps the same page visible.
- You can ask another project for input in the same message as local edits. The other project answers read-only, and the original project keeps the edits.
- Browser tabs line up with the Work pane and slide with it when it opens or closes. Pinned usage stays above the conversation and hides when Work covers it.

<!--
Verified published Stable release 479319779 (2026-12-12), source bd4d60f69acc8e0470b864b3efa88c8e340c3441, 12 assets.
-->

## 2.18.1 - 2026-12-12

- Project bots can forward read-only follow-up questions phrased as “can you also ask” while other work is running.
- Live pages can recover a project's private preview link when a running server is missing from discovery.
- Chromium downloads in the background after the desktop opens. Work shows download progress if you open a page before setup finishes.
- The browser content filter can start when the Linux desktop launcher leaves files open.
- Pinned usage and window controls stay in place when you open or close Work or the sidebar.

<!--
Verified published Stable release 479276201 (2026-12-12), source 0ad5fb8d880fcbaa3b403c461848850d2e016bf5, 12 assets.
-->

## 2.18.0 - 2026-12-12

- Ask one project to check details with another. The receiving bot can read its own checkout and reply to the original project without starting implementation or publishing anything.
- Updates wait for chat recovery before stopping the host. Restart checks use indexes for unfinished work so long conversations take less time to check.

<!--
Verified published Stable release 479252881 (2026-12-12), source ea43043074b6675f09a7920fbdd1a9d025b6668f, 12 assets.
-->

## 2.17.0 - 2026-12-12

- The Work area now uses embedded Chromium on Mac and Linux. Tot Browse can read below the fold, click, type and scroll in managed tabs. The engine downloads on first use. Linux password-keyring actions remain available only in WebKit builds.
- Follow-ups sent while a worker compacts its conversation now wait in its own queue and automatically resume delivery when compaction finishes.
- Settings opens in a centered dialog over your workspace. Close it with Escape, the close button or a click outside to return to your chat, draft or Usage page.
- When you ask Tot to show a page its desktop browser already reached through a link, it reuses its own matching tab without reloading the page.

<!--
Verified published Stable release 479235155 (2026-12-12), source 0c755bbde8db7b5533983a9c7512325c5ed1a379, 12 assets.
-->

## 2.16.0 - 2026-12-12

- Settings now has a dedicated sidebar, clearer groups and compact controls across all twelve pages. Tot, T3 Code and T3 Chat keep distinct inset surfaces in light and dark modes. Retired palettes fall back to Tot.
- Desktop updates show one installation progress view while the local host restarts. Ready updates keep the version visible without technical verification text.
- Project chats group work, knowledge and pull requests in a compact toolbar. Mini chat shows its conversation title and keeps worker activity clear of the transcript.
- Back returns to the chat list in single-pane layouts. Group chats show a simpler member count and skip bots already addressed in the same hand-off chain.
- Desktop browser cleanup leaves tabs you opened or interacted with in place, even after you hand control back to Tot.

<!--
Verified published Stable release 479010980 (2026-12-12), source 7900e366810899ea3b3ccfd0b277b82549b35eb9, 12 assets.
-->

## 2.15.1 - 2026-12-11

- When Claude reports 0% without a five-hour reset time, a Claude-only usage recheck waits briefly for confirmation without sending another model request.

<!--
Verified published Stable release 478974577 (2026-12-11), source 90d240c1c6bb982ce52364c2e816360d3aad271c, 12 assets.
-->

## 2.15.0 - 2026-12-11

- Ask Voice what shipped last in a project. Tot asks the project bot to check releases, deployments and merged pull requests. With no bot available, Tot checks releases and pull requests directly.
- Call overviews have longer to finish and keep the summary when an optional bullet fails validation. Failures now explain what went wrong without posting call excerpts.
- Settings and chat share a searchable model picker with Favorites and enabled providers. Providers now puts enabled accounts first and keeps controls compact on narrow screens.
- Open and close Work area from the top-right split-panel button, even with the sidebar hidden. The button stays in place and has a subtle shaded background while open.
- Pinned providers show the percentage left above a slim color meter. Hover for the reset countdown. Adding or removing a pin keeps the terminal and changes buttons clear.
- Draft pull requests stay out of To review and its badge until ready. Retry a stopped change request with the original feedback, move it back to review, or clear it while the branch is still a draft.
- The Claude reset timer sends its check in a private Haiku thread and records success only after an OK reply and a fresh five-hour window from the same account.

<!--
Verified published Stable release 478923435 (2026-12-11), source 62d8dcffcbd4766c0c98bfb9fc2b4e73de0c59ae, 12 assets.
-->

## 2.14.1 - 2026-12-11

- Replies show as soon as their text arrives. A long first chunk appears at once, and the end of a finished reply lands within a few frames instead of trickling in for up to a second.
- Host updates restart much faster. The backend's history is cloned instead of copied page by page before the update, which took about 25 seconds on a large history.

- Browser work no longer stops with "the saved browser is not bound to this computer". When the saved browser is offline or was replaced, or a scheduled routine has no browser of its own, Tot uses the hosting computer's browser.

- A device that fell behind now offers the newest release instead of an older one. Opening Updates re-checks, and an update already started moves to the newest release instead of failing.

<!--
Verified published Stable release 477675539 (2026-12-11), source 14005e8c4cd7c7be457b7e254972544a24e137e7, 12 assets.
-->

## 2.14.0 - 2026-12-10

- Desktop updates download and verify in the background, so a new release is ready to install with one Restart. Snapshot builds, returning to stable and updates that include this computer's host still ask first.

- Worker results show as a compact card with the outcome and first lines, and the full report opens from Show report. Tot follows a result with a short reply instead of restating it, and no longer posts progress narration.
- Asking Tot to ship or release a project hands the job to that project's bot.

- A message you send while Tot or a persona is replying now steers that reply right away. It is queued only when the reply can't take it yet.

- Group chats: only the members you @mention reply, and @everyone asks the whole chat. Bots no longer reply twice or bounce messages back and forth.
- Mentions now show as chips in group chat messages and in the composer. Arrow keys move through the mention list, and Enter adds the mention while you keep typing.
- On a Mac that has the system setting turned on, typing two quick spaces after a word now adds a period.

<!--
Verified private Stable release 476869219, source e382bd93bff46257219a0d966fad1618309422d7, 12 assets.
-->

## 2.13.1 - 2026-12-10

- Project and worker conversations open faster after your computer sleeps or changes networks. Tot no longer waits on a dead connection before loading them.

- Review is easier to read. Pull request descriptions render as formatted text without raw HTML, and long bot changelogs are left out. List rows wrap instead of cutting off titles and details. After you send a pull request back, Approve is hidden until the branch updates.

## 2.13.0 - 2026-12-10

- Worker threads show live work the way the main chat does: the running step and the Working line shimmer while the worker runs and go still when it finishes. When the working line above the composer changes words, the new words roll up into place.

- Tot keeps replies in the main chat short and on the latest message. Casual questions get a few sentences instead of an essay, and quick reactions like "huh?" get a direct answer instead of a recap.

- Pinned usage in the top bar sits in one outlined group with thin dividers between providers. Pointing at one gives a soft highlight instead of a dark block.

- Chat text no longer shows through the working line and workers pill above the composer when you scroll. They sit on a solid backdrop that fades into the chat above.
- Worker activity groups say what the worker did, such as "Edited 2 files · 3 reads, 1 command", "Explored 4 files, 2 searches" or "Ran 3 commands". While a worker is thinking, the group shows "Thinking" with the topic it's on.

- A message you send while Tot or a persona is replying waits under the reply as Queued, then sends when the reply finishes. Choose Steer to send it into the current reply now, or Edit to take it back to the composer.

- Personas and project bots always start with their Tot tools, such as the browser and routines. A persona could start a reply before its tools connected and then say it couldn't use them.
- Personas check their routine history when you ask whether or when a routine ran, instead of saying they can't see it.
- Personas have a model picker under the composer, like project bots. Default uses the persona's own model, or Tot's.

- Streaming replies stay closer to the newest text. The reveal flows at the speed text arrives instead of trailing a full update behind.

- Word, Excel and PowerPoint files in chat open in Tot. Choose Open preview to read them as a PDF, or Save to keep the original. The host needs LibreOffice for this. Tot also makes these files in their real format when you ask for one.

- Live Voice on desktop removes Tot's own voice from your microphone. You can talk over Tot to stop it, and Tot no longer hears itself through your speakers and cuts itself off. Your words also reach Tot sooner after you stop talking.

- Antigravity shows its usage limits as soon as Tot checks it, like the other providers, instead of only after you've used it once. A successful limits check also confirms the Google sign-in, so the "not checked yet" note goes away.

- Group chats no longer show up in Tot chat as messages you didn't type. When a room needs Tot, it arrives as a small notice named after the room, and Tot answers in the room.
- Tot stops repeating what project bots and personas say. Their replies already show in Tot chat under their own names, so Tot only adds what you need from it.

- The project page is quieter. Project work drops its helper text: an empty list just says "Nothing running", the task above a group of workers is one muted line, and Project knowledge no longer explains itself above Memory and instructions. The Chat button is gone from project headers; start a group chat from Chats. A running worker no longer turns into a black box when you point at it.

- A project bot can open pull requests and ship work you ask for in its own conversation. Its workers used to push the branch and then stop with "this request holds or forbids a PR or push", because only requests sent through Tot chat counted.

- Review works on every connected device, such as a Mac reaching the host over Tailscale. It used to say "This device has not been approved for this action." Group chats work from connected devices too.
- Review shows all your pull requests instead of failing with "This PR page is too large" when you have many projects.

- Project bots in a group chat now reply. They used to fail with "The project bot needs an authorized request that is still active." Sending changes back from Review to a project's bot works again for the same reason.
- Tot is optional in group chats. Add or remove Tot like any other member, so two project bots can plan together on their own.
- Chats has a proper first screen that explains what a chat is for, instead of the same prompt twice. Checkboxes in the member list stay visible when you hover a row, and a chat's title no longer slides under the sidebar button when the sidebar is closed.

<!--
Verified private Stable release 476651028, source cae09bbe36dfcc9128a06bd8e25ff6ccd139fb10, 12 assets.
-->

## 2.12.0 - 2026-12-10

- Settings has a cleaner, flatter look. Buttons are compact outline buttons of one height. Switches are flat, and a provider that can't be turned off looks like any other switch that's on, with a tooltip saying why. Fields and tab bars sit on soft wells instead of black boxes. Personas, Routines, Apps & connections and Hapstack show their items as one list with dividers instead of a stack of separate cards. Delete is a trash icon. Pages the previous refresh missed now match the rest.
- Each provider in Settings › Providers has a pin. A pinned provider's usage shows in the top bar as a compact pill with its logo, a ring and the percent left in its tightest limit, turning orange and then red as it runs low. Pins from the Usage page show the same way.

- After you send a message, the working line above the composer appears at once and stays until Tot's reply starts, even when the host takes a while to start, such as just after an update. Before, it disappeared after 15 seconds and could come back only after the reply had already arrived.
- Tot's backend database stops growing without limit. Every six hours, a background pass deletes event-log history that is more than a day old and already saved in the conversation records Tot reads, then returns the freed space to disk a little at a time. Your conversations, replies and work history are untouched. On a long-used install this shrinks a database of several gigabytes to a fraction of that, so the first message after a break no longer waits on a cold, oversized database. The pass runs at low priority and doesn't hold up chats. After a restart it waits until its next scheduled time instead of starting over.
- Tot reads only the project list when that's all it needs, such as for project settings, pull request lookups and handoffs. Before, each of those loaded every thread the backend had ever run, which slowed any reply that started at the same moment.
- A project's bot makes small fixes itself instead of always starting a separate worker. A quick, focused change in a clean checkout happens right in the project conversation, on its own branch with a pull request, so it finishes sooner. Larger or longer work, work that needs its own checkout, and anything you ask a worker for still go to a project worker. Tot's coordinators on Codex also have their shell back, so they can run quick commands directly the way they can on Claude.
- Tot's four longest tool descriptions (personas, routines, request tracking and starting a project worker) are less than half as long. They now say what each tool does and when to use it, instead of restating rules the server already enforces. Every reply sends less text to the model.
- Tot's backend no longer freezes while it reads or writes its database. All database work now runs on worker threads. A slow disk or a large read delays only that one request, instead of stalling every open conversation for several seconds at a time.
- Replies in long conversations start sooner. Before Tot sends your message to the model, it now reads only the recent part of the conversation's history plus the few older records that still matter, instead of all of it. On a conversation with thousands of turns, each message used to read about 34 MB of stored history; now it reads about 1 MB. Older history is still loaded on demand for the rare cases that cover the whole conversation, such as switching providers.
- New-message indicators work like a messaging app. A reply you're already watching at the bottom of the conversation no longer flashes an unread dot in the sidebar. When replies arrive while you're scrolled up, the pill reads "New messages" and takes you to the first new one.

<!--
Verified private Stable release 476286610, source 86bec72133b7a5e148723e5dae9e63c7e3e55b12, 12 assets.
-->

<!--
Verified private Stable release 476592612, source f1dc5d4d8c9dc57e983f47613bab542bc9c3af63, 12 assets.
-->

## 2.11.0 - 2026-12-09

- Main chat on the desktop now gets Tot's reply text the moment it's written, the way project threads and the iPhone already did, instead of re-reading the whole conversation after every change. Replies start flowing sooner and run more evenly, and the host and app do much less work while Tot is writing.
- Replies stream in smoothly in every conversation: main chat, projects, personas, workers and group chats. Text flows at a steady pace instead of landing in chunks, each new word fades in, the reply's bottom edge glides open as it grows, and half-written formatting such as an open bold, a bare list marker or a half-arrived table row waits until it's complete. The conversation scrolls with the text as it arrives, never ahead of it into blank space, and opening another conversation or chat shows it at once. Tables fill in a row at a time, and the last stretch of a reply keeps flowing at the same pace instead of appearing all at once when Tot finishes. New messages in group chats flow in the same way and now show their Markdown formatting. With motion turned off, text appears at once as before. The iPhone app paces streamed replies the same way and fades each new stretch of plain prose in.
- Chat details use icons: a pencil to rename, an add-person icon to add members, a minus to remove someone, and a trash icon in the header to delete, with a short confirm bar. A new chat picks its project from one Project field that opens into a list with each project's icon. The old row of project chips and its explanation are gone, and Create sits in the header.
- Review and Chats look cleaner. Review groups pull requests under each project's icon, and each row shows a pull request icon colored by its state, its number and its line changes. Status and checks are quiet outlined pills, and the open pull request's header shows its project icon. Each chat in the list has one icon: the project's for a project chat, otherwise the chat's initials.
- The iPhone app catches up with the desktop. Main chat's status line shows the same live step or playful thinking words with elapsed time, running workers read "N workers running", and the sidebar has Chats and Review, including proof screenshots and the project page's Chat button.
- Review queue. A new compact Review page in the sidebar lists every open pull request on your projects, grouped by project, with a count of how many wait for you. Tabs separate To review, Sent back, Merging and Done. Opening one shows the agents' proof (screenshots, and recordings you can save and play), what the work was for, its checks and description. You can:
  - **Merge.** It merges at once, or merges on its own when its checks pass. It refuses if the branch changed since you looked or it has conflicts. Failing checks need a second click to approve anyway.
  - **Request changes.** Your feedback goes to the project's bot to fix on the same branch, and is also commented on the pull request. The pull request comes back marked "Updated" as soon as the branch moves.
  - **Ask for proof.** The project's bot is asked to run it and attach screenshots or a recording.

  Tot now attaches proof with the pull request link so it shows up there.
- Group chats can be about a project. Pick the project when starting a chat, or press "Chat" on a project page to open its latest chat or start one. The project's bot joins, and every member is told it owns the project's code, tasks and pull requests, so they ask it rather than guess. Tot can start project chats too.
- A chat's header shows its members as overlapping avatars with a people count, instead of "4 members". The chat composer matches the main one and drops the "@ to mention" hint.
- While Tot is thinking with nothing more specific to report, the line above the composer cycles through playful words like "Percolating…", "Noodling…" and "Hatching a plan…". Real steps such as "Searching the web…" still show as they are.
- Project knowledge now shows the project's memory: the decisions, commitments and preferences Tot and the project bot learned from you, which every task in the project starts with. Forget any item there, or open the full list in Settings › Memory filtered to the project.
- Group chats. Chats has its own place in the sidebar and works like a team chat app: your chats are listed beside the open one, messages show each speaker's picture, name and time, and typing @ suggests who to mention. "New chat" puts Tot, personas and project bots in one conversation, and the members button opens details for adding or removing people, renaming the chat or deleting it. A message with no @mention goes to everyone; @mention someone to ask just them. Members can @mention each other to hand off, and a chain of bot replies pauses after five so it can't run on. Each member answers in its own conversation and the room collects the replies, showing who is replying now. Tot can also make and post to chats when you ask, and answers there when you @mention it.
- Above the composer, Tot now shows what it is doing in a live line, such as "Looking into it…", "Starting a worker…" or "Searching the web…", with elapsed time. Running workers show as a quiet "N workers running" link on the same line, replacing the inset cards. The link opens the work view.
- The project page's folder icon is now a labeled "Knowledge" button. It opens Project knowledge: instructions and documents that the project's bot and every worker read on each task, on top of the repo's AGENTS.md or CLAUDE.md. The panel explains this, and empty sections offer "Add instructions" and "Add document" in place of a blank line.
- The project "Jobs" button is now "Work" and matches the other header buttons. The Work pane says when nothing is running.
- The Personas page is a roster like a chat app: each persona shows its picture, name, when it last replied, and its job, or "Working…" or "Needs you" when that applies. Busy and unread personas come first. "New persona" opens the creator, and older routine threads sit under one "Earlier threads" section instead of a History button on every row.
- Tot can create and refine personas on its own when a job calls for one, and tells you what it made and how to call it. Sending work to a persona and deleting one still follow your words, and a stopped request can't save a persona.
- Each persona is one continuous conversation. Scheduled routine runs post into it, queued behind any live turn, instead of opening a new thread every run.
- Tot uses its personas and project bots as a team. When a persona's job or a project bot's project matches part of what you asked, Tot asks it directly and tells you who it asked, without waiting to be told.
- Persona consultations (one bot asking another for advice) run read-only without approval prompts, so they no longer stall.
- Voice calls know Main chat is their own chat area. Tot on a call can read what you typed, pasted or attached in Main chat, and what Main chat answered, and can post lists, links, code or anything else you ask for into the chat.
- Read-only project checks run in your normal access mode instead of the Supervised (approval-required) mode, with read-only enforced by the sandbox, so they never wait on prompts. Tot's worker status now says when a project thread is blocked on an approval instead of reporting it as still running.
- Attaching files from the paperclip works in the installed desktop app. Release builds were missing the native file picker, so clicking attach showed "file dialogs need Rune's native-file-dialog feature".
- Read-only project checks no longer stall. Tot's background read-only workers used to stop at command approval prompts that nobody could see, so a question like "is the uncommitted work needed in prod?" never finished. They now run in a read-only sandbox without prompts: reads go through, and any write is refused and reported.

<!--
Verified private Stable release 476166074, source c4982fa23d8e44fb7a6c8967931d3c13a644aca2, 12 assets.
-->

## 2.10.0 - 2026-12-08

- Tot answers quick project status questions itself, but when an answer needs commands or file reads across a project's checkouts, it asks that project instead. Tot says it asked and stays free for your next message, and the answer arrives as a notification.
- The update popover matches the new Updates page: each device is a row with an icon, name and version, a colored status dot, and a progress bar only while it's downloading. The empty gaps and dark boxes are gone, and "What's new" sits in a lighter card.
- The desktop Usage page shows each limit as a ring with the percent left in the middle. Rings are colored by what's left: green, yellow at half, orange at a quarter and red in the last tenth. Account cards and the Providers list match the rest of the app, and the Providers and refresh buttons are cleaner.
- Pin up to four accounts from the Usage page to show their rings in the top bar. Each pinned ring shows the account's tightest limit with its provider's logo, refreshes every minute, and opens Usage when clicked.
- The desktop Updates page is easier to read. This desktop and the host each get the same card: an icon, name and version, a colored status ("Up to date", "Update available", "Needs attention") and the action on the right ("Update to v2.9.1", "Download only"). Update channel and "Resume threads after updates" now sit together under Preferences, and release notes take less space.
- Desktop Settings refresh: on/off settings are now sliding switches instead of "● On" pills, text fields sit softer inside their cards, and Save stays quiet until you change a name.
- Host & devices shows an icon and pairing age for each device, lists the newest pairing first, and tags older duplicate pairings so stale ones are easy to revoke. A host whose Tailscale is set up outside Tot shows "Managed by host" instead of a switch that only produced an error.
- "What's new" after an update no longer gets stuck on "Loading notes…". It stops waiting after a few seconds with a Try again button, and still shows the installed version's notes when a newer release is already out.

<!--
Verified private Stable release 474778488, source 5f29e749ce31974bcf76bc0d6d31a1baf288aa3a, 12 assets.
-->

## 2.9.1 - 2026-12-08

- Tot uses much less background CPU while idle. Projects you aren't viewing check their remote every 10 minutes instead of every 30 seconds (auto-pull projects keep the faster check, and a merge still refreshes its project right away). Folders without a usable remote are checked hourly, and failing checks back off. The desktop app stops re-reading the full sidebar every 5 seconds when its live update feed is connected and nothing is running.

<!--
Verified private Stable release 474730255, source 31006cc50f76643f7c2e230dbec1ad1e30f2e391, 12 assets.
-->

## 2.9.0 - 2026-12-08

- Project workers open a PR for checked work by default instead of waiting for you to ask, and still merge into main only with your approval. Merged worktrees and branches are cleaned up without asking. Cleanup is no longer blocked by installed dependencies or build output, by delivery notices older than a week, by workers that switched branches, or by Tot's own release-record branches.

- Tot's worker briefs now say whether a job should finish quickly or take the time it needs. Workers finish the assigned outcome instead of stopping at a plan, a partial sample or a fixable check. Tot splits work into parallel tracks only when the parts need different context or can be checked on their own. Briefs carry what Tot already found so workers don't repeat the investigation, and Tot's instructions no longer state the same rules in several places.
- Settings has a cleaner, more compact layout. Each page has a one-line summary, section labels are easier to scan, and setting groups sit on raised cards.
- Buttons, fields, switches and tabs have a consistent tactile style across the app. Buttons are raised and press in when clicked, and fields and switch tracks are inset.
- Menus, popovers, dialogs, the composer and conversation cards share a lit top edge. Header icon buttons lift on hover and stay pressed in while their panel is open. Segmented pickers across Settings and the model picker use the same inset rail with a raised choice.

<!--
Verified private Stable release 474642181, source 303ac5e2c46edde147e782e9ba9e7440af0b969f, 12 assets.
-->

## 2.8.0 - 2026-12-08

- Projects have a dedicated chat, shared instructions and text documents, and jobs that group the workers serving one request. Start a blank project or use an existing folder. Main Tot coordinates across projects.
- Project context opens from the folder icon as a compact inspector beside the chat. New projects get editable starter instructions for the project lead and its workers.
- Browser controls close when you click outside, page zoom has a clearer control, and agent-controlled tabs use a small blue cursor. Adding a screenshot keeps Send in place while the image uploads.
- Developers can test an embedded Chromium browser with Tot Browse in Tot Dev on Apple Silicon and Linux. It supports rendered page text, typing, normal wheel direction, annotation, and steadier tab switching. The installed browser is unchanged.

- Paused workers have Resume and Settle actions and no longer appear under Working. Worker transcripts are read-only. Send follow-ups through the project chat.
- The Personas list shows one row per persona with optional conversation history. Inactive conversations no longer inherit a spinner from another conversation.
- A finished Grok reply no longer keeps its worker running indefinitely while Tot waits for a detached shell command to report its exit.

- Choose a linked Git worktree from the branch picker, or open its local edits directly from Project changes. Clean worktrees stay out of the changes menu.
- Project changes opens faster across multiple repositories. Returning to an unchanged Changelog tab is faster, with the full document still available to search and select.

- Live Voice sends a project update, or any question that needs deeper thinking or coordination, to that call’s Main Tot chat and speaks the result. Interrupting the short acknowledgement does not cancel the lookup. Ordinary conversation stays in the call.
- Live Voice keeps talking while a Main lookup runs and keeps quoted call history separate from current authorization.
- Follow-ups can join an active Grok worker at a safe point when its CLI supports steering. Ordered follow-ups still wait their turn, and Tot shows when it cannot confirm a steer.
- Worker queues take less space in the transcript on desktop and iPhone. Read or cancel queued messages, or use Send now when the active turn can accept them without stopping.

<!--
Verified private Stable release 473511238, source ac2a88c595d80bee98f957bd8670c8092ce63289, 12 assets.
-->

## 2.7.0 - 2026-12-07

- Paired iPhones can open the details of a worker's activity, including the available command output.
- Project workers receive the actual assignment without repeated standing instructions. Explicit Patcher and Ship commands point workers straight to the pinned skill. Workers can use a project board to spot overlapping files without sending coordination messages.
- Tot agents can read an exact PR and inspect its checks, discussion, or diff as needed. An authorized worker can open and link a GitHub PR from its checked, published branch.
- Agent terminals can list saved project scripts and start one by name from the owning thread’s checkout. Existing tool calls remain compatible while Tot advertises its own names.

- Live Voice understands familiar project names like “Nicolette” for numbered checkouts, uses that name back during the call, and asks when more than one project matches.

- Live Voice checks what shipped in the project you named, reads the changes without asking again, and distinguishes published releases from merged PRs.
- Worker activity keeps the last available command output when the provider finishes without a final output snapshot.
- Project workers receive shorter Hap Mode dispatches. Recent Codex runtimes no longer receive a duplicate copy of the app instructions after context compaction.

- Long project and worker conversations load a smaller recent window and keep receiving replies without repeatedly reloading history. Older messages remain available when you scroll back.

<!--
Verified private Stable release 472798273, source 578cb7028b632ad356b8e8ebf46e230b0b76df2d, 12 assets.
-->

## 2.6.0 - 2026-12-07

- iPhone shows separate server and hosting app versions and distinguishes the two install steps.
- Send follow-ups from an authorized worker’s conversation on desktop and iPhone. Messages stay in that worker’s thread, and retries don’t send duplicates.
- iPhone shows provider-published reasoning and concurrent work in the worker activity feed. Codex file-edit activity preserves all reported files and diffs.
- Compatible Antigravity CLI sessions accept steering in the running turn without cancelling its tools.
- Antigravity can show subscription limits for a file-backed Google sign-in without using another account’s quota.
- Persona routines keep their progress and results in their own threads and out of Main chat. Routine history still shows the outcome, and persona threads retain their own unread state on the host.
- Live Voice recognizes project names with numbers spoken digit by digit and keeps follow-up task and pull request lookups on the right project. It asks before sending to a name shared by a project and a persona, and checks GitHub for the latest published Tot release.
- Tot can close a clean, finished worker checkout after a completed rebase or branch switch. After a switch it verifies both tips reached the default branch, preserves both branches, and returns the worker to the registered checkout without switching that checkout's branch.
- On iPhone, project and persona messages appear without a separate “Sending…” line. On iPhone and desktop, a project response that is starting no longer appears queued, and Main distinguishes messages waiting to send from messages queued on the host.
- Ordinary project messages no longer include an unrelated worker roster in the model prompt. Activity questions still get the project’s current roster.

<!--
Verified private Stable release 472667159, source 194e02e1f24274141b36c4dc7accbd872c6f4f13, 12 assets.
-->

## 2.5.1 - 2026-12-07

- Live Voice keeps consistent call style across tool synthesis and conversation turns without repetitive self-introductions, filler preambles, duplicate split-turn replies, or irrelevant Channels wording. `list_projects` returns all authorized registered projects with query and pagination support (excluding internal scratch workspaces), project lookup resolves spoken aliases honestly with verified closest matches, multi-project pull request lookups chunk safely instead of failing with a page-size error and sort merged PRs by merge time, and follow-up turns preserve verified project context and interrupted speech.

<!--
Verified private Stable release 472515171, source 54e56ce2d5479fd86e78c3efca8a7c2ceebac654, 12 assets.
-->

## 2.5.0 - 2026-12-07

- Live Voice acts as the call version of Tot: ordinary conversation, follow-ups, host lookups, memory recall and saving, read-only registered project files and PRs, routines (list, pause, resume, and time-based creation), Act As persona listing and delegation, provider usage limits, live web search, and registered project handoffs stay in the call without unnecessary Main chat model turns while preserving Main's identity, project ownership, routing conflict checks, verified user evidence, permissions, stops, and approval gates, and speaking actual project and persona results back during the call. Conversational replies retain fresh session context, host clock readings, the `marin` voice preset, longer in-call context, and brief acknowledgements for slow requests, while natural date and time wording hits the direct host clock path.
- Live Voice reads back available results from the project work you asked for, even when the project bot’s reply only points you to the thread.

<!--
Verified private Stable release 472352057, source c9ef480e00bf5bb89136de04c40b094eb4000044, 12 assets.
-->

## 2.4.0 - 2026-12-07

- Live Voice on desktop and iPhone now uses OpenAI Realtime. Saved GPT-Live selections move to GPT-Realtime 2.1 without changing your OpenAI key.
- Realtime Live Voice can speak a ready answer without waiting for a progress update that hasn't started. Interrupting before a reply starts stops that reply without cutting off the next one.
- Live Voice reads finished project replies during the call even when Main is busy. Routine clarifications can stay in the call, and interrupted replies are no longer treated as fully spoken.

- Follow-up lookups in Realtime Live Voice can answer sooner. Tot skips routine filler, gives brief updates for slow lookups, and can still speak the answer after you interrupt an update.
- On desktop, Realtime Live Voice keeps listening for the end of your turn while it filters out its own playback.
- The iPhone Live Voice waveform smoothly follows microphone and reply audio, and rests when both are quiet.
- iPhone Live Voice indents your captions to distinguish them from Tot's. A soft fade shows when there's more to read above or below.

<!--
Verified private Stable release 472255497, source 77c2e55aa0f85ed5994e339c459764f8328de4d9, 12 assets.
-->

## 2.3.1 - 2026-12-07

- Agent messages have their inset bubbles again and stay left-aligned with their sender in desktop and iPhone chats.
- Realtime Live Voice shows each spoken caption once on iPhone and desktop. On iPhone, captions are centered and long transcripts scroll in one place.

<!--
Verified private Stable release 472161647, source eaf41a1779ae6aeb110a4d73680e3e445e392c97, 12 assets.
-->

## 2.3.0 - 2026-12-07

- Live Voice ignores more background sounds and speaker echoes without cutting off replies. Realtime waits for your words before starting the next reply.
- On iPhone and desktop, speaking over Tot in Live Voice cuts off the current reply so you can keep talking.
- Choose GPT-Live 1.1 or GPT-Realtime 2.1 for your next Live Voice call in Settings → Providers on desktop and iPhone.
- Live Voice knows the host time and your selected project when a call starts. It checks open tasks again before telling you what’s still open.
- Project Team uses a two-person icon on desktop and iPhone.

<!--
Verified private Stable release 472099738, source 5e85700468bcd656bf0cec9254a5ad22164bf27f, 12 assets.
-->

## 2.2.0 - 2026-12-07

- Live Voice keeps desktop and iPhone captions in spoken order and keeps non-speech cues out of requests. Exact Tot version questions use published release notes directly, and post-call overviews have their own centered card in Main.

### Desktop

- The project bot icon, sidebar toggle, Team, and Pull requests stay aligned in narrow desktop windows.
- Project Team opens with Snoozed collapsed and shows its count. Working rows put the spinner beside the title and keep stop and delete in the worker thread.
- Thread photos show a ready thumbnail while the detailed preview loads. Reopening a recent preview can show it without another download.
- Workers waiting for a shared checkout stay under Snoozed and continue in the same thread after a verified handback.
- Agent updates show on the left with their sender in Main, project, and persona chats. Only your own messages appear on the right.
- A host update waits for active work to save its provider session and retries the same update when safe. It no longer reports this wait as a failed install.
- Worker threads now show readable command text, tool names and targets, and expanded command input, tool payloads, diffs, search results, and provider-exposed thinking summaries across multiple open rows while keeping secret redaction, private-reasoning protection, and fast messages-first loading.
- Usage refreshes provider limits automatically while open and keeps an inset manual refresh icon. Last-known readings are marked, and a passed reset no longer shows the old allowance.
- The Electron desktop client can still stop a leftover host process after a quick service restart and crash.

### Development and packaging

- Project workers (`tot_qa_wait`) and project bots (`tot_project_qa_wait`) can now register waits on the QA runner's simulator and build-cache leases on the local Mac or a configured trusted SSH Mac device host, snoozing until both leases clear and waking once without another handback prompt.
- New Git writers delegated by project bots use independent worktrees by default and prefer the fetched default branch over unrelated checkout changes.
- Simplified Tot coordinator, project-bot, and worker instructions with explicit stable/volatile tiers, role-scoped guidance, parallel tool-call batching, and per-turn runtime instruction deduplication on ACP, Cursor, and Muse sessions.
- Linux AppImage validation builds can supply MP4 video and audio playback in Tot’s embedded browser without system codec setup. Bundling is not enabled in published builds.
- Tot build and QA workflows reuse compatible caches and existing simulators. Finished runs remove their own scratch while keeping test evidence and release artifacts.

### iPhone development build

- Project Team opens with Snoozed collapsed and shows its count.
- Team shows workers waiting for a shared checkout under Snoozed.
- Worker activity rows align with desktop to show action labels, structured command/tool input and output sections, and live detail refreshes while running.
- Appearance can update the host and synced devices or stay on this iPhone. The phone offers the same bundled themes as desktop.
- Main and project chat show worker activity and reply status in separate Liquid Glass cards aligned with the composer's plus button. The cards are opaque when Reduce Transparency is on. Main also shows when work is waiting or workers are snoozed.
- Main shows Working immediately when you send from idle, and Queued when the host queues your message. Unconfirmed delivery still appears on the message itself.
- Updates shows which project conversation is blocking a host update and lets you open it to review the decision.
- Follow-ups retain their place in Main and project chats as replies stream and queued messages start.
- Project chats no longer show worker traces or internal update markers. Worker threads still show their activity.
- Tap a draft photo or file to preview it before sending. Tap its X to remove it.
- Project, persona and worker threads open at the latest activity instead of replaying pages from an old cached position. Revisiting a project chat shows its recent messages while the latest page refreshes. Earlier activity remains available on request.
- Reopening Tot chat catches up without replaying missed messages on screen. The latest messages stay in view unless you were reading earlier history.
- If dictation needs a speech model, Tot asks before downloading it. The microphone stays off until you tap Dictate again.

- In flight shows held and blocked tasks with their reasons, even when no worker is running.
- Chat no longer shows a reconnect notice when the conversation is live and another host request fails. If chat stops updating, it says whether Tot is reconnecting or the conversation is syncing.
- The iPhone screen stays awake while Tot records dictation in chat. Normal auto-lock returns when recording stops or you leave the composer.
- Question cards show the prompt first, with compact choices and room to type.
- Tot chat shows the transcript when it reaches the latest message instead of leaving it behind a loading spinner.
- Project and persona chats accept photos from Photos, Files, paste, or drag and drop without reporting an image-format mismatch. Documents still attach as files.
- Photo drafts show compact thumbnails with a remove button. Sent and received images appear individually in Tot, project and persona chats and in read-only worker transcripts.
- The new-message marker stays in the gap between messages as it appears or clears, so it doesn’t move the transcript.
- A compact spinner and live worker count sit above the iPhone composer. The count stays visible while Tot is also working, and its small background keeps it readable over scrolling messages. Tap the count in Tot chat to open In flight, or in project chat to open Project team.

- The project count moves with the Channels sidebar and fades in when it loads late.
- Personas uses the same inset cards as the other drawers. In flight opens at half height when there’s no activity.
- Provider limits shows the reset credit balance beside a compact Use credit button.
- Swipe-to-reply is off. To reply to a message, touch and hold it and choose Reply.
- Marking messages read clears the divider without shifting the conversation.
- Provider limits uses the same drawer palette and inset provider cards as the rest of the app, without row dividers.
- Tot, project, Persona, and worker chats share the native scrolling viewport. Worker text no longer appears through its title bar, and its message bubbles stand out from the drawer.
- Persona avatars have an opaque backing so transparent parts don't show the chat underneath.
- Project and Persona chats use Tot's keyboard and send motion, and the send arrow stays visible until the host confirms delivery.
- Saved conversations open already positioned, without animating historical messages into place.
- The minimized call waveform is centered between the orb and the controls. Tap the pill to reopen the call, or use Mute and End separately. The pill settles out before giving its space back to the conversation.
- Project and Persona chats use Tot's native text editor and show sent messages immediately while the host confirms delivery.
- Project and Persona chats have the same translucent header and centered high-density avatar above a glass name label.
- Worker drawers keep their transcript and navigation bar on the same canvas, with provider and model details retained after work ends.
- Project, Persona and worker chats open on the latest messages without needing a scroll gesture.
- A swipe on the Channels drawer dismisses it without opening a project or Persona row.
- The orb starts with a full-size frame from the live renderer, so it no longer grows out of a flat placeholder.
- A quiet connection chime follows iPhone sound settings and is accompanied by two short haptic taps. Ending a minimized call dismisses the pill without yanking the composer upward.
- The call orb and waveform stay put when the timer and captions appear.
- Channels slides out while the destination opens. Its inset project list fades at the edges while more projects are offscreen.
- The Team icon turns green for the same active project work shown in its drawer. Project chats start loading as Channels closes and show a loading state instead of a blank transcript on a cold open.
- Settings and other iPhone drawers share their Rune surface color with the content inside, including when opening a detail view.
- In flight, Project team and the working cards share one native drawer presentation.
- Jump to latest stays visible and tappable while you scroll older messages in Tot, project, Persona and worker threads.

- Working cards open a drawer for just that project, with its bot chat and worker threads. The drawer and In flight use the same Rune theme colors.
- In flight updates automatically without a Refresh button.
- The In flight drawer uses compact desktop-style project groups with project icons, worker model details and timers.
- The main conversation catches up from where it left off when you return to the app. Project, Persona and worker threads refresh sooner while work is running.
- The call screen opens and closes without waiting on microphone setup or teardown. Playback buffers briefly to smooth uneven audio delivery.
- Project activity and Team show project and provider icons, worker models, reasoning and elapsed time when available.
- The Personas picker uses saved avatars, and Channels uses desktop-style project initials and a compact reconnecting row.
- The call orb moves down from the chat header when you start a call, and settles into the compact pill as it unfolds when you minimize. The waveform follows what is playing as well as what the mic hears, without repeating status text.
- The Tot orb has a placeholder on cold start and crossfades between the call and chat states.
- Tot chat has a translucent header with a larger centered orb and a glass call button. Jump to latest stays clear of the call pill.
- Worker threads open without a composer, and show a spinner beside the title while working. Questions and retry controls stay below the transcript. Project and Persona chats stay writable.
- Channels and the project toolbar show live activity in green. Personas open their own chat, and Settings uses the same Hugeicons as Channels.
- Minimized calls have a distinct control strip that reserves space above the composer. New replies in Tot, project and Persona chats stay marked until you focus the composer.

<!--
Verified private Stable release 472015505, source 57d402035ec665689cf3a3ad8e9d8a8f06c0600e, 12 assets.
-->

## 2.1.3 - 2026-12-07

### Main and Live Voice

- Main can save and recall preferences more reliably. Live Voice can ask Main for your saved weather city.

### Desktop

- Main chat and worker activity load more efficiently on slow connections. Cold project opens avoid duplicate history requests, and interrupted connections recover sooner.
- Worker history loads messages and activity sooner, retains cached activity, and preserves scroll position when loading earlier messages.

### iPhone development source

- Fixed a stale host-update banner and a Jump to latest button appearing at the newest message.
- Composer photos show a local preview while upload preparation runs. Worker history opens messages first, and chats show verified agent sender names and icons.

The desktop packages do not update the separate iPhone development app.

<!--
Verified private Stable release 471900124, source 186e3fd5c65677712f25c137cd77a37c5d2d12f8, 12 assets.
-->

## 2.1.2 - 2026-12-07

### Desktop

- Rune's Send answer button is more compact, and transcripts separate submitted questions from your answers.
- Live Voice keeps the waveform visible through pauses and acknowledges slow lookups or handoffs before speaking verified updates. Retry audio appears only when a reply was missed.
- Ending a call closes the panel immediately. Tot chat shows when the overview is being prepared, then displays a phone icon, duration, and summary.

### iPhone development source

- Idle Main and project chats no longer show an empty work card. Project Team is still available from the top-right icon.
- Closing In flight during a refresh no longer shows a red cancellation error.
- The Send answer button is centered, and transcripts show submitted questions and answers separately.
- Live Voice acknowledges slow work and finishes the call overview in the background.

The desktop installers do not update the separate iPhone development build.

<!--
Verified private Stable release 471731159, source 8f7c6d82611a23ea36ddbd77ad3ca75f3bd746ae, 12 assets.
-->

## 2.1.1 - 2026-12-07

### Chat

- Tot creates PDFs in its configured scratch storage so a full shared temp quota no longer blocks the export.

### Desktop

- PDFs in chat open directly in Tot’s viewer when you click the attachment.

### Project work

- Tot snoozes unfinished Antigravity work when the provider reports a quota reset. It resumes the work once at that reset unless it was stopped or remains on hold.

### iPhone development build

- Open Project Team from the top-right icon or the card above the composer, even when no workers are running. Project Team opens with Settled visible and keeps your place when you return from a worker. In flight updates automatically.
- Chat attachments open on the first tap. Screenshot previews can open while chat syncs, and failed previews offer **Try again**.
- Provider limits refreshes Antigravity quota and distinguishes unknown quota from zero remaining.

The desktop installers do not update the separate iPhone development build.

<!--
Verified private Stable release 471695243, source 217c989b624e0925631ce3216cb3a93a3dc202b0, 12 assets.
-->

## 2.1.0 - 2026-12-06

### Chat

- On iPhone and Rune desktop, ask Live Voice to hand work to Main or show a finished answer in chat. The call reads updates back, keeps its transcript separate, and posts a synthesized overview with the duration, decisions, takeaways, and open items when it ends. If the configured model cannot generate one, Main shows that it is unavailable.
- Live Voice shows each speaker’s captions separately, so Tot’s reply no longer replaces the caller’s words while they are both speaking.
- Live Voice uses Main Tot’s authorized tools for project questions and lookups without needing a handoff phrase. Date and time questions use the Tot host’s clock instead of a model guess.
- Project handoffs lead with the assignment and pass along only the exact user wording needed for approvals or constraints. Corrections stay with the existing worker and checkout.

### Desktop

- Host updates keep unconfirmed sends without replaying them. Tot confirms messages it finds after restart and leaves other sends marked as unconfirmed.

<!--
Verified private Stable release 471235868, source 619bce9b18b8f0c867727e21eca6a14347f95b53, 12 assets.
-->

## 2.0.0 - 2026-12-06

### Removed

- Shared Groups is no longer available. Existing group data stays on the host.

### Chat

- GPT Live calls have their own conversation. When a call ends, Main receives one overview for the next conversation without starting a reply.
- Main shows “Tot is working” as soon as a request starts. Queued requests and unconfirmed deliveries have distinct statuses.
- Expanded worker activity stays open and holds your reading position as messages and activity arrive. At the bottom, the thread still follows the latest updates.
- Large conversations open faster over slower connections. Pasted images preview in the composer before their upload finishes.
- Reduced intermittent reconnect banners caused by busy host reads.

### Desktop

- When a pending decision blocks a host update, Updates names the project and thread and lets you open it for review. A worker still pausing is shown separately.
- Preparing another Linux update keeps an already verified AppImage available. If its files are missing, Settings offers to download them again.
- Project Team shows workers and their models under Working, Snoozed, and Settled. Eligible workers resume in the same thread at a verified provider reset. Unknown resets, pauses, and holds do not start work.
- Open In flight from the Main composer activity card. The standalone view is gone, and the card still opens the scrollable popover.

<!--
Verified private Stable release 471171876, source 9f31bf7f14c655dce66f5f72d8211c06a0206bb7, 12 assets.
-->

## 1.22.0 - 2026-12-06

### Chat

- Switching chats, opening worker threads, and sending messages take less time in long conversations and busy projects. Live replies refresh faster.
- Main Tot confirms when it sends a request to a project bot, without waiting for that bot to start.
- Project bots can use a model’s advertised reasoning or thinking level, including Antigravity models that report one. Follow Tot still inherits the lead model and its settings.

### Desktop

- The Work browser no longer shows a warning over a loaded page when the page tries to open a blocked address. You still get an explanation if you enter an unsupported address yourself.
- Queued worker messages use a compact layout with readable previews and accessible Cancel controls.
- Rune worker threads show expandable live activity with clearer command, tool, failure, and provider reasoning details where available. Earlier work stays in the timeline.
- Returning to Tot chat from a project no longer scrolls older text into view as the conversation opens.

### Browser

- Tot reuses its own browser tabs across follow-ups. Idle project workers keep their tabs, and other workers open separate tabs even on the same site.

<!--
Verified private Stable release 471123412, source 915cc412f366939e34a46054d5f5f608c7912906, 12 assets.
-->

## 1.21.0 - 2026-12-06

### Native chat

- Agent messages show who sent them and use their existing avatar or project icon when Tot can verify the sender.

### Desktop

- Worker controls align in a responsive header. Work activity appears between messages in the transcript, with expandable summaries and earlier activity on demand.
- The send button slides a short distance inside the composer. Long clipboard text attaches as a text file, while short pastes stay inline.
- Main and project chats show bot activity separately from worker activity on solid inset cards. The bot appears first in its activity list while working.

### Project work

- Tot can reuse project-specific feature maps and recurring corrections when it briefs workers. Reconciled checks keep the original command when the provider records it through a shell launcher.
- Tot now tells workers when a quick fix only needs a small check, while keeping required checks and stronger verification for consequential changes.

<!--
Verified private Stable release 471043265, source 3834f155e45663e8a8d06dc16e1c3c89214a5f86, 12 assets.
-->

## 1.20.1 - 2026-12-06

### Chat

- Replies start sooner in long conversations. Open project and worker chats on desktop show new text without waiting for a background history refresh.
- Queued follow-ups in long conversations no longer need to reload old messages before they can start on the same model.
- Project chats show routine worker progress without starting another reply. Decisions, blockers, and results still reach the project lead.
- Tot follows up on concrete pending work and looks up earlier reports when they matter, instead of rechecking finished replies.
- Live Voice saves the exact greeting, audio check, or name answer in Main without asking Tot to answer it again.

### Desktop

- Pull request files show added, removed and unchanged code with line numbers. Open Raw diff to inspect or copy the original patch.
- Main and project chats keep room above the composer for the worker activity card, so messages and Jump to latest stay put when it appears or disappears. Scrolling messages fade behind the translucent card without an opaque strip.
- Follow-ups stay in place while replies stream. In Main and project threads, a reply to a different, earlier request is labeled when both requests are visible.
- Loading earlier messages in desktop chat keeps the reply you were reading in place.
- Worker threads show recent messages first. Open Activity to load work details when you need them.

<!--
Verified private Stable release 471011117, source ee41a53ea4cc1dce8fdd926279beb3a7df037c51, 12 assets.
-->

## 1.20.0 - 2026-12-06

### Chat and work

- Long local and project chats load earlier messages faster. Worker catch-up reads skip unrelated history, and Main restores published replies without loading a full conversation projection.
- Main Tot waits for its own project controls when starting a Codex session. If the connection fails, it reports the connection error instead of answering without those controls.
- Project bots can carry your original approval into the next step on the same worker after it reports completion.
- Pull request routines wake only for event types allowed by the task. Project routines ignore pull request activity from other projects.
- You can rename a routine even when its project is unavailable.
- Main and project chats show Codex replies as they arrive, even within a single paragraph. Provider startup and project transcript reads no longer wait on an unrelated SQLite writer.
- Claude replies start appearing before each block finishes. On desktop, Main chat updates more often during replies.
- Project routines can watch specific local files without running a bot until their contents or presence change. Signed GitHub webhooks can trigger project routines for matching pushes and issues.

### Desktop

- Mouse wheels and trackpads scroll Mini Chat when it floats over a web page on Linux Wayland.
- Mini Chat keeps your reading position when you hide or minimize it and reopen it.
- Worker chat aligns inset Stop and Delete controls with the title. The Project team header no longer repeats the running count.
- Tot chat keeps the same messages in view when you switch to another conversation and back.
- Project chats open sooner when Tot has already started loading them. A slow first open no longer looks like a lost connection.
- Pending work cards in Project Team keep the worker and model without the extra Starting label and dot.
- The Linux Work browser has rounded bottom corners again.
- On X11, typing after attaching a browser screenshot goes to chat even if the pointer is still over the page.

<!--
Verified private Stable release 470958341, source 550e9532eaf92888f76e38a18881746b158e321e, 12 assets.
-->

## 1.19.1 - 2026-12-06

### Chat and work

- Tot retries when worker status stops loading and shows when that status is unavailable. This does not pause or restart workers.
- Project chat shows your message immediately without a delivery caption under it. Queued and held messages have a small status icon, and unconfirmed sends still offer Retry and Edit.
- Open project chats avoid repeat history reads while their live feed is current. Read-only send checks no longer wait on the SQLite writer when a reader is available.

### Desktop

- Use less side padding around the project name and Pull requests button in compact chats. Wide chats keep their existing alignment.
- On Linux, the Wayland Work browser skips idle redraws and an unused full-frame graphics copy. Tot’s decorative avatar pauses while a web page is visible. The browser has square lower edges, and web pages show through Mini Chat’s rounded corners.
- Use the refresh icon in the Project changes popover and in Settings → Projects.
- Mouse wheels and trackpads scroll chats and thread lists again on Linux Wayland.
- Agent terminals keep Output and Stop separate, even in narrow windows. Output opens a scrollable console that follows new lines.
- When both desktop versions support host handoff, the verified new local host keeps running as Tot reopens. Interrupted work no longer has to resume twice.

The first update from 1.19.0 still uses the older restart path. Host handoff requires support in both desktop versions. Linux hosts managed by systemd still use the restart path. This release restores scroll input but does not change how long chats restore a saved position.

<!--
Verified private Stable release 470902826, source ab3e3b97263952c14ffa27fc588bca2b35245cd0, 12 assets.
-->

## 1.19.0 - 2026-12-06

### Action needed

- If your Tot host still uses an older system service, choose **Set up this computer** to move it under the app and keep the same host data and device connections.

### Chat and work

- New messages reach open project, persona, and worker chats sooner, especially on slow connections.
- Long desktop chats that open at the latest message can show the transcript sooner.

### Desktop

- On supported native Wayland sessions, the Work browser opens inside Tot. Touchscreen sessions and systems that cannot host the embedded view still use a separate window.
- **Quit Tot** keeps hosting if work or a decision is pending. If the host app crashes, its services shut down with it.

### Usage

- Usage shows the remaining Antigravity quota and reported reset times for the default shared Google sign-in on hosts with a supported Antigravity CLI.

<!--
Verified private Stable release 470876674, source 8bcfcaa15cce1e13cd5e5c9e11bbc12e8e2f5c68, 12 assets.
-->

## 1.18.0 - 2026-12-06

### Chat and project work

- Open Groups to keep people, Main Tot, project bots, and personas in one shared conversation. Mention the bots you want to reply, and add participants as the work grows.
- Unanswered coordination questions from earlier completed worker runs no longer block project bot follow-ups. Current questions and approvals still apply.
- Project bots can still follow up with their own workers and read or answer pending worker questions if native tool discovery fails. Stops, holds, and approval requests still apply.
- Eligible Project Team workers move to Settled when their last follow-up finishes. Automatic settlement leaves queued messages and unanswered questions in place.
- Tot chat keeps quiet project bot follow-through out of the conversation and preserves earlier answers when a worker finishes silently.

### Desktop

- The embedded Linux Work browser keeps keyboard focus when the pointer leaves a page. On native Wayland, the separate Tot Browser window fits narrower layouts.
- Open In flight from the Tot chat composer without leaving the conversation. Done or Escape returns to the same draft and scroll position.

### Developer tools

- Agent terminals show who started a dev server, its status, and its output.
- Project workers can start named dev servers in Tot terminals. Live pages finds verified HTTP previews bound to the host’s Tailnet address.

<!--
Verified private Stable release 470772781, source 93670bfe420a89ea435335969db1b0f15c0e5446, 12 assets.
-->

## 1.17.0 - 2026-12-05

### Live Voice

- Live Voice no longer cuts off queued replies when captions arrive late. A slow status lookup no longer mutes your next question's answer, and delayed captions have more time to reach a delegated request.

### Chat

- Open project bot and worker conversations update live on iPhone and desktop. Accepted messages appear on connected devices without showing a second copy of the local send.
- Main Tot resumes queued messages after a late follow-up moves to its own turn. Already accepted messages are not sent again.
- Follow-ups in Tot and project bot chat can steer as soon as a starting provider turn is ready. Stops and held or earlier queued messages still take precedence.
- Project chat keeps internal Tot handoff briefs in activity while showing direct user messages and the bot’s replies in the conversation.

### Desktop

- Recently opened project chats keep their messages visible while Tot fetches new replies.
- On native Wayland, the Work tab and your system's window switcher identify the separate Tot Browser window by name.
- The Chat button and title sit closer to the left edge of the Pull requests page.
- What’s new opens by default in the update popover. Long release notes scroll inside their section while Update settings stays visible.
- Project changes uses a plus/minus icon in the top bar to distinguish it from Pull requests.
- Verification popups return you to the Tot tab that opened them. If a site needs a passkey or security key that Tot can't use, open the site in your default browser from More browser controls.

### Projects and workers

- An unrelated project chat message no longer blocks a worker follow-up you already authorized in the same turn. Stops, holds, and pending decisions still apply.
- A project bot can answer the exact worker question it was notified about after the worker receives a follow-up. Approval requests still need your decision.
- Project bots can start a handoff from your verified request and follow-ups without repeating them word for word. Your limits, holds, and approval requirements still apply.
- Long worker threads open faster in Rune and show an earlier message when recent work steps fill the first page. Loading older history preserves the expanded work groups already on screen.

<!--
Verified private Stable release 470707536, source f0d82444fdbc241c5b3a96e77ad1cc3a761388d5, 12 assets.
-->

## 1.16.0 - 2026-12-05

### Chat

- When a connection returns, Tot’s host skips superseded draft reply updates so chat can catch up with less data.

### Projects and workers

- Browser tools in project chats, workers, and personas wait briefly for the sending computer’s browser details, just like Main Tot. Scheduled work stays on its original browser unless you explicitly switch it.
- Project workers can use the same shared skills as the request that started their work.
- Tot gives private workers shorter instructions focused on their assignment and carries existing merge approval to the worker who owns the PR. Required checks, approvals and holds still apply.

<!--
Verified private Stable release 470650739, source 81cf061444ab5d237ca9a51434f60f77062faa9f, 12 assets.
-->

## 1.15.1 - 2026-12-05

### Chat

- Main Tot keeps queued user messages in order when a new message arrives during a reply.
- Main and project chat check less saved state before starting a reply.

### Projects and workers

- Cross-project starts keep their verified scope when unrelated messages arrive in the same conversation turn.
- Worker Delete reports held messages or decisions without stopping or clearing work, and can be retried after the blocker is resolved.
- Cancel confirms removal of the selected queued or held message and shows a failure if Tot cannot confirm it. It leaves the rest of the queue alone.

### Desktop

- Tot chat loads even when background work is busy. Tot and project conversations can show their messages and unread marker while the channel list is still refreshing.

<!--
Verified private Stable release 470155565, source 6dffd540b071d53abf95766516af35fd02e537e8, 12 assets.
-->

## 1.15.0 - 2026-12-05

### Live Voice

- Desktop calls filter low-frequency microphone rumble and keep audio timing moving while holding back speaker echo.
- Desktop and iPhone show when a reply is pending. If Voice can’t confirm a readback, you can retry it without resending the request.
- Voice is guided to answer everyday questions directly and stay quiet while you speak. Project handoff confirmations wait for an accepted receipt.

### Projects and workers

- Expand worker steps to see safe command previews, file names, and known tool actions. A search with confirmed no matches no longer counts as a failed step. Real errors, stopped work, and confirmed provider retries stay visible.
- If an agent loses the acknowledgment for an accepted mid-turn message, retrying with the same request ID can recover it after the turn ends without sending another message.
- Queued follow-ups keep their order when Tot automatically continues a worker after a restart. Explicitly held or stopped work stays held.

### Project chat

- Project messages show when they are sending or received. Queued and Held still reflect the host's run state.
- Old questions from finished turns no longer block steering a live reply. Waiting messages keep their order and run before routine worker updates.

### Worker threads

- The queued messages panel has readable previews, clear Held and Queued labels, and larger Cancel buttons.

### Desktop

- Open uploaded and Tot-made documents from chat. Read text in place, view PDFs in Tot’s browser or your default browser, and save the original files.
- Tot waits for its conversation service on a slow host startup. Reopening Tot no longer prevents that service from restarting after a crash.
- Draft previews sit inside the composer, with one paperclip and no counter. Sent photos keep their proportions without bars and stay visible while project chat refreshes.
- Dictate sits closer to Send or Stop. While recording, the composer shows Cancel and Finish and keeps your draft and attachments. It restores the draft with the transcript when dictation finishes.
- Dictation never sends audio off the computer. Find setup instructions for the local runtime and English speech model in **Settings › General › Dictation**.
- Updates keeps Download next to the available version and says when it is checking the release. The install dialog puts the device, version, and restart impact ahead of the release notes.
- Prepare and verify Stable updates for linked computers before confirming installation. Linked computers update before the host carrying your connection, and the paired desktop restarts last.
- Project bot headers no longer show a Queued badge. Queued work is still visible in Team and In flight.
- Project bot progress messages no longer show internal update markers.
- Routine controls are easier to read and click, and move below the details in narrow Settings windows.

### Project bot handoffs

- Project bots can retry a handoff after Tot replies to a blocker, without asking you to repeat the original request. Your limits still apply.

<!--
Verified private Stable release 470106763, source cdaf787b8a38fb819970d72a526fd2fb861825f9, 12 assets.
-->

## 1.14.1 - 2026-12-05

### Projects and workers

- Project bots can start work you previously handed off to another project without asking you to repeat it. The receiving bot keeps your original limits on what it can change or ship.

<!--
Verified private Stable release 470056744, source 7f163adcd099f9d4fa047c3acf82ef9e44d1b00b, 12 assets.
-->

## 1.14.0 - 2026-12-05

### Projects and workers

- A project bot can hand off your original request, with its limits intact, even after the conversation moves on.

### Desktop

- Draft attachments sit in a compact tray attached to the chat composer. Large batches scroll without crowding the conversation.
- Settings stays responsive during an update check. You can change recovery settings or switch to an available update channel without waiting for a release lookup.
- Read what's new directly in Settings → Updates. Scroll the notes to see earlier releases.
- Desktop chat opens without waiting for settings or worker status. Project chat and worker status recover sooner after reconnecting.
- Running workers show a small spinner in Project Team, so the selected worker is easier to spot.
- Blocked work in In flight is easier to scan, with quieter Dismiss and Draft retry controls. Dismiss shows a focus outline only when you use the keyboard.

<!--
Verified private Stable release 470038598, source f8308fc4593a94d69275f3f588c31d04b8ba6f10, 12 assets.
-->

## 1.13.0 - 2026-12-05

### Projects and workers

- Project chats open without waiting for background reads. Read worker transcripts stay visible while they refresh, and queued photos keep their loaded previews.
- Project Team starts with Settled collapsed and shows a spinner for running workers. Worker activity counts failed steps separately from the worker’s outcome.
- In flight groups blocked, held, and review items by project. Dismiss an idle blocker without deleting its history, or prepare a retry draft in its project chat.
- Project bots can hand off work to another project when you ask them to start it in a follow-up. The original instructions and limits go with the assignment.

### Desktop

- Settings → Updates returns to Up to date after an install and stays compact when there are no notes. Stable and Latest show build labels without commit hashes.
- Draft files appear in a drawer attached to the composer.

<!--
Verified private Stable release 470008147, source 525f6922204d3d81d264e2a676490275a0832e0e, 12 assets.
-->

## 1.12.0 - 2026-12-05

### Projects and workers

- Project bots can hand work you explicitly assign to another registered project bot. You can see whether the recipient has accepted it, and its result comes back to the sending project chat.
- Project bots can steer their own workers after the original request scrolls out of view. Your stops and approval decisions still apply.
- Worker threads show live steps you can expand. In flight shows why work is held or blocked, with links to the worker or pull request when available.
- Find or add a project from the sidebar, or press Command+K on Mac or Ctrl+K on Linux. Project Team shows who's working and lets you reopen finished worker conversations.
- Open pull requests from project chat. The list updates as you watch, and confirmed merges appear in the conversation with a link to the pull request.
- When a worker's checkout can't be restored, you can move the conversation to the project folder without resending the failed request.

### Desktop chat and browser

- Messages appear as soon as you send them. Tot shows when work is queued or starting, keeps late replies in order, and opens unread chats at the New messages divider.
- Project chat keeps messages visible while reconnecting. An accepted message no longer shows as failed just because the connection drops later.
- Use the desktop composer microphone to dictate editable text. Dictation uses the OpenAI voice key on your Tot host.
- Generated images appear in desktop chat. Photo previews hold their size while loading and wait for the original when the thumbnail would look blurry.
- In the Work browser, choose **Sign in privately** to enter credentials without giving agent tools access to the tab. On Linux, you can save and fill passwords from your desktop keyring without submitting the form.
- Your chat stays writable while the Work browser reconnects. Tot can continue on the same computer and in the same tab when it returns.
- Linux docks show the Tot icon for the running window. Tasks opens faster when you have a long history of scheduled follow-ups.

### Updates

- Choose **Stable** for published releases or **Latest** for snapshots where that channel is configured. Updates shows the installed build and asks before installing and reopening.
- Switch from Latest back to Stable without waiting for a higher version number. If Stable can't safely open the host's data, Tot leaves the current host in place.
- **What's new** groups notes by release. Tot keeps the Updates page steady during checks and downloads, and explains what to do if an update fails.

### Live Voice

- Tot waits for the verified answer to a project lookup. If a reply isn't read aloud, it stays in chat and can be read when you wake the call.

<!--
Verified private Stable release 469969538, source 9ab9344088f061a3a4e6026ab85782dfc5d2be3d, 12 assets.
-->

## 1.11.4 - 2026-12-04

Project chats handle waiting messages more clearly, worker threads load more reliably, and closing the Linux window leaves Tot working in the background.

GitHub published release `469747035` as Latest stable from `79159183dec048dde076f5f3776f929c380ed3b8` with 12 verified assets. [Tot 1.11.4](https://github.com/hapwi/tot/releases/tag/v1.11.4)

### Host

- A worker report gets a delivery receipt even if the project bot starts processing it before the sender gets a response.
- Project bots can steer and stop their own workers from a later worker report even after the original request scrolls out of recent history. Stops and approval holds still apply.
- Project errors and the Codex sign-in page identify Tot when you are using Tot’s host, not a separate T3 Code instance.
- You can ask Tot to switch a scheduled persona routine from a retired browser to the host’s current Tot browser without changing the schedule or copying sign-ins.
- Worker questions appear in Tot chat and in the project chat that owns them. Answer from either place and the question closes in both.
- Open a worker marked Needs your answer in Project team to see and answer its question in the worker thread.

### Live Voice

- Tot opens with a brief greeting after a break and uses recent conversation when you come back soon.
- Ask which projects are registered or send a request to a project by name. Tot confirms when the project bot accepts it and tells you when delivery is blocked or unconfirmed.

### Desktop

- Outgoing messages keep the same bubble when the host accepts them and history updates. Project chats no longer show routine Sending or Sent labels under messages.
- Worker threads show when history is loading or reconnecting, and keep recent messages on screen during brief interruptions.
- Previously opened chat photos stay ready when you switch threads. The photo tiles stay in place as previews load.
- Browser tools can press Enter on a focused page control in Rune. Unsupported key commands are reported without retrying, and page snapshots say what they leave out.
- Rune snapshots can distinguish missing H.264/AAC support from whether a visible video is playing. The Linux AppImage can check the system's video components without launching Tot.
- Taking over a Rune browser tab cancels agent input still waiting to be sent to WebKit. Handing it back does not revive that input.
- Project chat keeps its transcript and worker list on screen when a history refresh fails. If the problem persists, it shows a reconnect notice and clears it when chat updates again.
- The activity cards say what stopped updating. Tot no longer asks you to connect T3 Code when setting up its own host or reading Tot worker events.
- Close the Linux hosting window without interrupting queued or scheduled work. Opening Tot again returns to the same session. Quit Tot still stops the host.
- Tot starts connecting to the local host while opening the window, and waits for that host to answer before opening chat.
- Project chats show accepted messages while they wait, mark queued or held follow-ups, and keep late replies in conversation order after reconnecting.
- Opening a webpage or searching from the Work area no longer closes Tot on affected Linux Wayland desktops with NVIDIA graphics.
- Question cards put the prompt first, let you type multiline answers, and keep Send answer in view while longer questions scroll.
- Work area uses a grid of panes to distinguish it from the sidebar toggle.
- In flight no longer reports that Tot is offline when only the worker-question check is slow.
- A compact inset above the composer shows current replies and worker counts together. Click anywhere on it to open worker details. While worker status reconnects, Tot doesn’t show a stale count.

### Web

- Project messages appear immediately and stay in place when history catches up. The Send button keeps its label, and unconfirmed messages can still be retried.

## 1.11.3 - 2026-12-04

GitHub published release `469717543` as Latest stable from `0c363d57e073e214a1f3decca3fd70a5ba968824` with 12 verified assets. [Tot 1.11.3](https://github.com/hapwi/tot/releases/tag/v1.11.3)

### Host

- Project bots can read and answer their workers’ pending questions without sending a separate message to the worker.
- Tot can finish saving a persona’s instructions when you ask to see them while the save is still in progress.

## 1.11.2 - 2026-12-04

GitHub published release `469380649` as Latest stable from `fad38686b3c4a460af476a848fd1f0c671759e49` with 12 verified assets. [Tot 1.11.2](https://github.com/hapwi/tot/releases/tag/v1.11.2)

### Desktop and host

- Tot accepts desktop connections sooner after its host relaunches. New browser requests use the sending desktop’s browser, or the host browser when sent from a paired iPhone.
- Browser tools connect on Linux Wayland, and a stopped browser page shows a reload message in its own tab.

## 1.11.1 - 2026-12-04

GitHub published release `469335675` as Latest stable from `4c7f6f5022f8d235f2e1652d594da6fc8f146365` with 12 verified assets. [Tot 1.11.1](https://github.com/hapwi/tot/releases/tag/v1.11.1)

### Desktop

- The sidebar button stays in the top-left corner when the sidebar is closed, even in project and worker chats with a centered header.

## 1.11.0 - 2026-12-04

GitHub published release `469314371` as Latest stable from `5ac0c7022dbe40a94439d5beaeb81097ec15a5f6` with 12 verified assets. [Tot 1.11.0](https://github.com/hapwi/tot/releases/tag/v1.11.0)

Project workers can now ask saved personas for advice without taking over their accounts or projects.

### Host

- Assigned project workers can consult saved personas for advice without using the persona's project or connected accounts. Persona routines stopped before dispatch no longer send a message.
- Continued engineering tasks read the Hapstack version they started with. Hapstack Settings now counts accepted project-bot worker handoffs that supplied workflow guidance.
- “What are you working on?” in Live Voice now checks the host's current activity.
- Tot chat uses a saved reply-length preference when it is backed by the user's words. The current request can still ask for more or less detail.

## 1.10.3 - 2026-12-04

GitHub published release `469292083` as Latest stable from `6d6284a6053ae370e46f57e0633d23515ae31388` with 12 verified assets. [Tot 1.10.3](https://github.com/hapwi/tot/releases/tag/v1.10.3)

Tot remembers what you’ve read when you update or reopen the desktop app.

### Desktop

- Updating or reopening Tot preserves which conversations you've read instead of marking old replies as new.
- In-app updates remove their temporary install files when an update cannot start or the previous version is successfully restored.

## 1.10.2 - 2026-12-04

GitHub published release `469233687` as Latest stable from `5cb24109f94985ed75525d140a1782386f883bd8` with 12 verified assets. [Tot 1.10.2](https://github.com/hapwi/tot/releases/tag/v1.10.2)

Tot plays a short connection chime when a Live Voice call is ready.

### Desktop

- Live Voice plays the same quiet connection chime as iPhone, once per call.

## 1.10.1 - 2026-12-04

GitHub published release `469191474` as Latest stable from `d9bef14f77839c160c78df45c3cd428484e70702` with 12 verified assets. [Tot 1.10.1](https://github.com/hapwi/tot/releases/tag/v1.10.1)

Tot answers current work questions from the live host activity feed, in chat and on calls.

### Host

- Tot chat and Live Voice read the same live worker and project-bot activity that drives In flight. A brief reconnect no longer comes back as “nothing is running.”

## 1.10.0 - 2026-12-04

GitHub published release `469154607` as Latest stable from `2bbec570d10b70bbd413f3c2826b32a364ba984c` with 12 verified assets. [Tot 1.10.0](https://github.com/hapwi/tot/releases/tag/v1.10.0)

Project workers can work independently from local Git snapshots, and the desktop browser stays visible when app popovers open.

### Desktop

- Clicking anywhere in the empty space of the composer puts the cursor back in your draft.
- Opening Agent terminals or Project changes keeps the webpage visible, and the page follows its pane as it resizes.
- Agents can keep separate browser tabs open while other agents work. A page that fails to load stays in its tab and does not pull focus from chat.
- In flight keeps the sidebar count and row status without repeating how many workers are active at the top.

### Host

- When asked for a report, Tot gives the findings in chat and includes the source link when available.
- Project implementation workers start from separate snapshots of the current local Git commit. Tot can combine checked worker commits without replacing uncommitted work in the main checkout.

## 1.9.5 - 2026-12-04

GitHub published release `469121167` as Latest stable from `89a2e52b87ec609d012051d54edfb7dd7f13c3ac` with 12 verified assets. [Tot 1.9.5](https://github.com/hapwi/tot/releases/tag/v1.9.5)

The desktop browser leaves the chat composer alone, and project bots default to using Tot worker threads.

### Desktop

- Background browser activity no longer forces chat to refresh. On Mac, a page coasting after a scroll no longer takes focus from the composer.

### Host

- Project bots send implementation to Tot’s worker threads by default, even for small fixes. Related changes stay with the worker already doing the work.

## 1.9.4 - 2026-12-04

GitHub published release `469067534` as Latest stable from `edf870072850164fc5a642824ee0a1917306ba3c` with 12 verified assets. [Tot 1.9.4](https://github.com/hapwi/tot/releases/tag/v1.9.4)

Project cleanup understands plain-language requests, and the chat composer lets go when you use the browser.

### Desktop

- Clicking or scrolling inside a browser page releases the chat composer’s focus without changing your draft.

### Host

- Tot understands a request to discard all remaining local work and sync a project to remote main without asking you to repeat exact phrases. Remote branches stay untouched.

## 1.9.3 - 2026-12-04

GitHub published release `469035016` as Latest stable from `1c7ef326038c16d1902cb9ee1f58e5adf28dde9b` with 12 verified assets. [Tot 1.9.3](https://github.com/hapwi/tot/releases/tag/v1.9.3)

Long chats are more responsive, browser labels fit, and Live Voice gives clearer transcripts and project updates.

### Desktop

- Typing is more responsive in long chats.
- Long names and addresses stay inside the browser’s Recent pages, Favorites and Live pages rows.
- In an open chat, new replies are marked with a blue divider until you return to the composer.

### Live Voice

- Tot checks named project activity directly and distinguishes a recorded worker completion from work that is still active or waiting.
- Short lookup preambles, repeated speaker echo and late transcript fragments no longer create as many stray chat bubbles.
- When asked who it is, Tot introduces itself as your personal assistant and briefly says what it can help with.

## 1.9.2 - 2026-12-04

GitHub published release `468962271` as Latest stable from `1b61f420e54763e7ed5531eedf23b0813ca62ad4` with 12 verified assets. [Tot 1.9.2](https://github.com/hapwi/tot/releases/tag/v1.9.2)

### Desktop

- The sidebar and Work area divider slide in and out while browser pages still switch without transitions.
- Command-Shift-S on Mac attaches the current browser page screenshot to the chat draft again.
- Worker threads are view-only. The header shows the recorded reasoning level when available, including Antigravity thinking levels reported by the provider.
- Tot opens local development previews at their verified Tailnet DNS links. If a link is not reachable or a port is ambiguous, Tot asks for the correct link instead of opening the browser’s localhost.

### iPhone development build

- Channels, project chats and worker transcripts use native iPhone scrolling. Closing Channels returns to the same conversation. Worker transcripts stay read-only, and project and persona chats use a compact native header and glass composer with dictation and attachments.
- The phone follows the host’s appearance by default, with per-phone overrides. All settings are in one place, and Terminals and Usage are in Channels.
- Calls open straight to a full-screen view with the desktop call orb. The compact controls appear near the composer only after you minimize.

### Live Voice

- Tot chat and Live Voice check the current project inventory for active-worker questions. In flight on iPhone groups live workers by project.
- If you interrupt a verified result, the full answer stays in chat and Tot can finish the missed point after your next turn.

## 1.9.1 - 2026-12-04

GitHub published release `468903544` as Latest stable from `1a0a80fa4e279789419d8c29d5970d74029486e2` with 12 verified assets. [Tot 1.9.1](https://github.com/hapwi/tot/releases/tag/v1.9.1)

Live Voice keeps the shared host responsive, and desktop pairing and browsing feel more direct.

### Live Voice

- Fixed a problem where a call could stall the host and leave other devices reconnecting.
- Tot uses GPT-Live’s default Marin voice, acknowledges accepted handoffs once, and gives short spoken updates. Earlier conversation stays out of new project requests.
- Calls still snooze automatically. Wake and End stay available without a manual Snooze button.

### Desktop

- Pairing confirms when your other device connects, removes the used code, and keeps the link behind a Copy button.
- The browser opens and closes without sliding the page around. Websites keep their own animations.

### iPhone development build

- Main chat opens with the native Liquid Glass composer, including dictation and attachments. The locally rendered Rune workspace uses the phone’s display scale, keeps pins visible during work, and remembers recent projects.
- Usage checks access with the paired host. Refreshing provider data or spending reset credits still requires full control.
- A quiet call can automatically snooze, turn off the microphone, and briefly wake the speaker for a requested result.

## 1.9.0 - 2026-12-04

GitHub published release `468850171` as Latest stable from `1183c47c450968a2c0ba44340b358ea892e44c3e` with 12 verified assets. [Tot 1.9.0](https://github.com/hapwi/tot/releases/tag/v1.9.0)

Live Voice now handles the conversation itself while Main Tot and project bots work in the background.

### Live Voice

- New calls use OpenAI GPT-Live 1.1 with the familiar Alloy voice. Tot answers greetings, your preferred name and simple follow-ups without waiting for Main Tot.
- Thinking pauses and quick acknowledgments no longer split one spoken thought into several chat messages. Tot hands off requests that need tools once and says the useful result when it comes back, including weather cards and replies from project bots.
- On desktop, a quiet call snoozes after two minutes, closes the paid voice connection and turns off the microphone. Wake picks up where you left off. A result you asked for can briefly wake the speaker without turning the microphone on, then the call goes back to sleep. End prevents later spoken updates.
- GPT-Live bills by connected time, including short spoken updates after snooze. Tot continues to use the OpenAI API key saved on your host. Subscription billing is not part of this release.

### Desktop

- Web links in chat, Work area notes, agent tabs and project discussions open in Tot's browser without moving you out of your current conversation or losing the draft.
- Tot uses Hugeicons for the sidebar, its toggle and other common controls. The Tot orb and project and provider marks stay the same.
- In Persona chats, the collapsed sidebar toggle stays in the leading corner, like Tot chat.

### Projects and tools

- Tot checks the project name, checkout folder and repository before handing off work. If two projects sound alike, it checks which one you meant rather than sending the request to the wrong bot.
- Project bots can use shared connections granted to their exact session and read their own project's issues. Existing permissions still apply.

## 1.8.0 - 2026-12-04

GitHub published release `468796051` as Latest stable from `a0070d2770ed3281d6bcb56c4e76b5a71b7def21` with 12 verified assets. [Tot 1.8.0](https://github.com/hapwi/tot/releases/tag/v1.8.0)

Talk to Tot on Mac, find running dev previews in the browser, and keep your place as you work.

### Live Voice

- On Mac, Tot asks for microphone access before connecting. If you previously denied access, Tot tells you where to turn it back on.
- Tot finishes speaking before starting another update. Short noises are less likely to interrupt it, and muting your microphone no longer mutes Tot.
- Tot speaks in the first person, uses your saved name when it fits, and picks up from your last exchange without reading it aloud. It keeps your words separate from its own replies and doesn't repeat the same recap as new results come in.
- The waveform is there while a call connects. The spinner gives way to the timer, and the card closes as one piece when you hang up.

### Browser and Simulator

- On Mac, plain HTTP dev previews can open inside Tot. If a page can't load, Tot shows the reason and a Try again button instead of a blank screen. This change doesn't affect the rest of Tot's network connections.
- New tabs show running dev previews as they start, including registered projects that already answer on your Tailnet. Tot doesn't open a new relay or change Tailscale settings for those projects.
- Pages wait until they're ready before appearing, so they no longer flash elsewhere in the app. On Linux without usable X11, Tot opens pages in its own native browser window.
- The “Take control” notice clears when you regain control or change tabs.
- The Simulator panel shows which Macs and iOS runtimes are ready, puts running simulators first, and shows progress while connecting. It explains how to add a Mac and gives a next step for common connection errors. Closing the tab leaves the simulator running, and agent access stays off until you enable it.

### Work area and chat

- Work area keeps your conversation or page in place and lists projects once, under Projects. Its sidebar row stays visibly selected whenever it's open.
- Double-click the divider to center the panes. They stay centered when the sidebar opens or closes. If you resize by hand, Tot remembers that width. The grip stays the same size and brightens on hover or focus.
- Floating chat uses the same panel and message colors as normal chat. Shadows separate it and the terminals and project changes popovers from what's behind them. The sidebar toggle no longer draws through the popovers or receives clicks through them.
- Sidebar controls line up with the worker's back button. Unread dots move to the right edge where there's no pin or activity indicator. In Tot chat, the phone appears beside the unread dot without shifting it.
- Icons stay the same size as the sidebar and Work area move. Attachment and send controls stay at the bottom corners as you type a longer draft.
- Agent prompts in project and worker threads name their sender. Longer handoffs start collapsed so you can spot your own messages.
- Messages sent from another device appear in the open conversation without waiting for the normal refresh. Persona chats show activity as soon as a send starts and can accept follow-ups in order without waiting for the earlier receipt.
- Project bot chats show when workers are still in progress, even after the bot finishes its own reply.

### Agents and updates

- Project bots keep their subagent tools when tool discovery fails, so they can run an isolated test or ask for a second opinion in your current thread. If a web read fails, they can try another authorized way to check a public project URL.
- Personas can manage their own routines in private chat, and project bots can see and manage project-specific routines.
- Tot checks for the latest desktop release again before downloading. If a planned fleet update would install a version that's no longer current, Tot asks you to review the refreshed plan.

## 1.7.0 - 2026-12-04

GitHub published release `468745659` as Latest stable from `3cae2bc9f935e85fea0041ff23262bda4ed5334e` with twelve verified assets. [Tot 1.7.0](https://github.com/hapwi/tot/releases/tag/v1.7.0)

Choose how Main Tot thinks and which model leads each project, right from chat or Settings.

- Project bot chats have a model picker. Follow Tot uses Main Tot’s current model and reasoning. Choose another model to override it for just that project.
- The composer’s model picker puts Reasoning and Access beside the model list and shows your current reasoning next to the model name. In a narrow window, switch between Models and Options to give each one more room.
- In Settings › Providers, find models in a searchable list and set the reasoning Main Tot uses for its next turn. The composer shows the same setting, and model changes keep your reasoning level when the new model supports it.

## 1.6.0 - 2026-12-04

GitHub published release `468695269` as Latest stable from `1d222d7c71b7f54d8f6bca9b371782efaa7779d4` with twelve verified assets. [Tot 1.6.0](https://github.com/hapwi/tot/releases/tag/v1.6.0)

Live Voice can answer sooner, and unread conversations show you where to start.

- The Live Voice phone icon stays visible when you move the pointer onto it in the Tot chat row.
- Opening an unread conversation shows a New messages divider in the thread and takes you to the new replies.
- The open sidebar's toggle now lines up with the trailing edge of the project list and search field instead of sitting further in.
- Built-in Tot tools stay available when another tool catalog fails to load. Personas can look up their routine runs without relying on what was said in the current chat.
- Live Voice can answer a greeting or acknowledge a request before Main Tot finishes. It sends the transcript to Tot chat in order and gives you a spoken recap as results arrive.
- Live Voice on Linux follows the desktop’s default audio devices through PipeWire or PulseAudio when available. The desktop call panel shows the Tot bot orb and keeps Mute and End together.

## 1.5.1 - 2026-12-04

GitHub published release `468583810` as Latest stable from `b33f3c16e5e49f4dc506ac29b1ec442b39af0c06` with twelve verified assets. [Tot 1.5.1](https://github.com/hapwi/tot/releases/tag/v1.5.1)

- Closing the sidebar moves its toggle beside the conversation's title, or inside the active panel, and gives the workspace back its full width. Beside a project's team, the closed toggle leads the team's header.

## 1.5.0 - 2026-12-03

GitHub published release `468479220` as Latest stable from `439c8d03d6f48ec8cd9775dff1c6b6c2d6291be9` with twelve verified assets. [Tot 1.5.0](https://github.com/hapwi/tot/releases/tag/v1.5.0)

Talk with Tot in Live Voice and use a smoother desktop workspace.

- Live Voice sends less repeated context on spoken turns and leaves excess readback in the chat without cutting off a sentence.
- Use Live Voice for quick updates and requests in main Tot chat. Tot confirms a project handoff only after the project bot accepts it. If the handoff is blocked, Tot says why.
- Start a Live Voice call with Tot from any page: hover or tab to the Tot chat row in the desktop sidebar and choose the phone. The call starts without leaving the page you're on.
- Live Voice calls stay in one flat panel, docked in the sidebar or floating when the sidebar is hidden. While connected, the panel shows the call status, an inset elapsed timer and an inset audio-responsive waveform, with Mute and End as the main controls.
- Interrupt Tot in Live Voice by talking. On iPhone you can talk over Tot at any time, and the separate Interrupt button is gone. On the desktop, Rune listens for your voice over Tot's echo, stops Tot and keeps your first words. A small stop button remains while Tot speaks, for loud speakers that drown out your voice.
- Talk with Tot in Live Voice from the desktop or iPhone. Start it from the microphone in an empty main chat composer on the desktop, or the waveform button on iPhone. Each spoken request is sent to Tot chat in order, and Tot reads its reply aloud as it arrives, skipping code, cards and links. Approvals stay in the chat. Live Voice uses your own OpenAI API key. Save it in Rune under Settings › Providers › Live Voice on the computer that hosts Tot. The key stays on the host, and saving or removing it takes effect without a restart. `TOT_OPENAI_VOICE_API_KEY` still overrides it. Talk over Tot to interrupt it. On iPhone, calls continue with the screen locked.
- The sidebar toggle now sits beside Tot chat on desktop. In split view, Agent terminals and Project changes stay over the conversation, apart from the Work area controls.
- The updater keeps device, version and progress readable during a restart, and Check for updates stays in place when you scroll release notes.
- Worker conversations open with messages rather than spending the first page on hidden tool activity. Opening a second Agent tab no longer leaves the first stuck loading.
- Quiet status checks no longer redraw identical conversation content. A slow checkpoint cannot hold turn startup indefinitely, and unchanged work can reuse its previous snapshot.
- Settings keeps read errors on the relevant page and uses the same inset controls across the directory.

## 1.4.2 - 2026-12-03

GitHub published release `468411165` as Latest stable from `c128bb2a1686f0e876fe5b68d71d619d54eab339` with twelve verified assets. [Tot 1.4.2](https://github.com/hapwi/tot/releases/tag/v1.4.2)

- Tot reconnects to this computer when you reopen it, even if the previous window is still shutting down. If it needs another try, you can retry in the same window without going back to setup.

## 1.4.1 - 2026-12-03

GitHub published release `468378926` as Latest stable from `4f2094da1dd7bc76e9ffffb06a2b20804cf14ff8` with twelve verified assets. [Tot 1.4.1](https://github.com/hapwi/tot/releases/tag/v1.4.1)

Find personas in one place, see agent screenshots in chat, and keep more room for files and diffs.

- Open Personas from one sidebar button to see all saved personas and start a private chat. Active personas still appear in In flight.
- Expanding the Work area leaves mini chat closed until you open it. In flight keeps worker rows flat beneath raised project headers.
- Chat headers stay centered in narrow desktop windows. Files and Changes put their actions in compact icon toolbars beside Refresh.
- Screenshots posted by agents display in chat when the original image is available on the Tot host.
- Project bots can use Tot's browser on the device that sent the request. They use web search first when available, and open the browser when search falls short or you ask for it.

## 1.4.0 - 2026-12-03

GitHub published release `468337690` as Latest stable from `5277e3dacf5a0bed8b47eb2b3b2f0bf287802a90` with twelve verified assets. [Tot 1.4.0](https://github.com/hapwi/tot/releases/tag/v1.4.0)

- Open saved personas from Channels and follow active personas in In flight. Direct persona chats stay in their own conversation.
- On iPhone, the fallback Channels drawer shows project icons and opens In flight. The native composer and Liquid Glass controls stay available.
- A due Claude reset routine checks its previous unconfirmed send against the host before running the next occurrence.

## 1.3.2 - 2026-12-03

GitHub published release `467828515` as Latest stable from `d22897432e928d5c83449b599908159256a48fa3` with twelve verified assets. [Tot 1.3.2](https://github.com/hapwi/tot/releases/tag/v1.3.2)

- Removed the extra Channels button in narrow desktop windows. Use the sidebar toggle to open your channels.
- Team and other chat controls keep their desktop size in narrow windows. The Team panel has an inset Close button that opens without a blue focus ring.

## 1.3.1 - 2026-12-03

GitHub published release `467757941` as Latest stable from `7ca87c6fdc0b9923edd824c4dd9b6c2d979799c5` with twelve verified assets. [Tot 1.3.1](https://github.com/hapwi/tot/releases/tag/v1.3.1)

- Worker follow-ups steer immediately when the provider can accept them, or queue on the same thread. You can give a project bot an ordered next step for its worker in a later chat message.

## 1.3.0 - 2026-12-03

GitHub published release `467729907` as Latest stable from `0878ffee8b7374235a5b60af111ef7cb78f247f3` with twelve verified assets. [Tot 1.3.0](https://github.com/hapwi/tot/releases/tag/v1.3.0)

- An update that restarts a worker twice can pick it up again even while its provider is still accepting the resumed turn.
- Project bots can steer an existing worker to assign a specialist subtask on the requested model. Team and In flight show a small count while its subagents work.
- The Providers page groups enabled and disabled providers and distinguishes the lead model from worker use and sign-in status. Worker routine tools now declare their app reference format for providers such as Neon.

## 1.2.0 - 2026-12-03

GitHub published release `467673079` as Latest stable from `bfe0e51c6b373149e8e2c8727bd7f054d86aacde` with twelve verified assets. [Tot 1.2.0](https://github.com/hapwi/tot/releases/tag/v1.2.0)

- Direct project chats replace the pending photo or text bubble when the host confirms the message.
- Addressed messages in Tot chat appear above their project bot replies, including after reopening the conversation.
- A usage-limited project worker asks whether to resume at reset or continue on another model. Your choice in direct project chat carries the existing thread and checkout forward.
- Every project bot in In flight has the same raised header above its workers.
- The model picker shows your choice immediately. Stars have their own buttons, and you can add or remove several favorites while they save.

- Main chat, direct project chats and addressed Rune messages now identify their sending window in the message request. A cold or renewing desktop window can send without a separate registration round trip on compatible hosts.

- Keep Working visible as a sent message enters host history and reuse the open host connection for project lookups. Tot and its workers start implementation and tests locally and carry development targets and PR holds through follow-ups.

- Send consecutive text messages to Tot and project bots without waiting for each HTTP response. Compatible hosts accept them in order and notify Rune when replies change. The composer keeps keyboard focus after Enter or Send.
- Bring the model picker, saved prompts, project and persona addressing, and unread receipts to Rune on iPhone. Worker cards in Team and In flight put the timer in the lower right, with room for the title and actions above.
- Project bots assign approved feature and PR work immediately, ask about unresolved decisions while the worker proceeds, and steer the same worker with the answer. Follow-ups carry the correction alone when the worker already has the current Hapstack instructions.

## 1.1.0 - 2026-12-03

GitHub published release `467566463` as Latest stable from `e23c2639b35d31cdefa27c9ac7c08b9f7b355659` with twelve verified assets. [Tot 1.1.0](https://github.com/hapwi/tot/releases/tag/v1.1.0)

- Show Stop immediately after sending a desktop chat message and check promptly for the first reply, then return to the normal refresh interval. Stop targets the displayed run and holds queued follow-ups. Follow-up messages carry earlier requests from the same turn.
- Route single-project status questions to the owning project bot. Show a small unread dot beside Tot chat and direct project conversations until the latest reply is viewed on this desktop.
- Keep bot-controlled browser pages under explicit Take control and Hand back controls, identify them in the tab strip, and remove the element annotation hint.
- Open and dismiss composer menus without fading across the input. Use inset, keyboard-navigable tabs across Work area project views.
- Keep pending host theme changes through Settings navigation and apply rapid preference changes in submission order.

## 1.0.0 - 2026-12-03

GitHub published release `467496845` as Latest stable from `16fd6f9b12231a6279132181dfff347e89914b98` with twelve verified assets. [Tot 1.0.0](https://github.com/hapwi/tot/releases/tag/v1.0.0)

- Foundry boards, file reservations, publication queues, and the Workspace preview tab have been retired. For new work, message a project bot. It assigns native workers and can open previews from project terminals. Integrations that call Foundry tools or its preview endpoint need to switch to the native project workflow.
- Keep chatting while Tot checks its workers or confirms an earlier message. Each message keeps its own delivery receipt.
- Show saved project names and icons when the desktop opens. A paired desktop stays in the workspace while its host is temporarily offline.
- Match the panel background while a new Linux browser tab waits for its first page.
- Show Stop in place of Send while a turn runs with an empty draft. Tot chat and project chats show Working as soon as a message is sent.
- Simplify empty states and Settings descriptions, and center text in Settings and Add project fields.
- Open the slash-command menu above the composer, keep mini chat above the browser start page, and give Hapstack a distinct icon in Settings.
- Show one Updates card on a computer that hosts Tot. A completed update clears its earlier failure message.

## 0.84.3 - 2026-12-03

GitHub published release `467411810` as Latest stable from `bab21ecb83e0c547d64f0dc058919b1ec4a86d0f` with twelve verified assets. [Tot 0.84.3](https://github.com/hapwi/tot/releases/tag/v0.84.3)

- Unblock host updates when an idle session has an orphaned unconfirmed routine notification receipt, and retire stale orphaned uncertain tool-result receipts on reconcile.
- Detect when a Linux desktop window shares the local host with a background hosting updater session so Settings › Updates shows one unified computer card with real hostnames across the fleet instead of conflicting "This desktop" and "Hosting computer" cards, and recover cleanly if the local supervisor restarts mid-handshake.
- Replace the large sidebar update status pill above Usage with a compact progress ring, loading spinner, and status indicator on the update icon beside Settings.
- Add Stop and Delete controls (with inline confirmation, leftover report/wake/worktree cleanup, and project-bot memory notification) for worker threads in Project team and the worker header.
- Open sent thread photos in the full lightbox preview modal when clicked, polish project icons with subtle lifted 3D squircle depth, fix layout overlaps and gray-out-on-refresh toggles in Settings (Providers, Host & devices, Updates, Apps), and stabilize row borders and refresh button widths to eliminate subtle UI shifting.
- Skip settled subagents and replace full-table `provider_threads` scans with indexed `UNION` seeks in Orchestrator V2 command projections.

## 0.84.2 - 2026-12-03

GitHub published release `467367292` as Latest stable from `002f1208e19abed0827a2efabd4fdd06ef5413b9` with twelve verified assets. [Tot 0.84.2](https://github.com/hapwi/tot/releases/tag/v0.84.2)

- Unlock lead model, option, and access settings on idle Tot Chat sessions instead of locking on historical work rows, and speed up message dispatch and startup polling on long conversations.
- Present a modern desktop browser User-Agent in the embedded Work area browser, inset the web viewport inside the panel frame with continuous bottom corners, hide the native web view behind full-window modals (including image previews), and cut out floating composer popovers in Mini Chat.
- Lift floating composer popovers off the thread surface and place Saved prompts entries inside a recessed inset well.
- Stop inserting boilerplate URL text into the composer when attaching browser annotations or screenshots, and render draft image attachments as compact rounded thumbnail tiles with a corner remove control.
- Place project pins in the rightmost sidebar slot and let active status spinners take over that slot while a project is running.
- Add drag-and-drop and keyboard reordering handles to the Usage provider selector and apply that order to provider cards and notices on the Usage page.

## 0.84.1 - 2026-12-03

GitHub published release `467324921` as Latest stable from `cb8fce570d270653db87b7561dc946907fa9b1ed` with twelve verified assets. [Tot 0.84.1](https://github.com/hapwi/tot/releases/tag/v0.84.1)

- The composer’s model picker has a recessed search field, matches model names with spaces or hyphens, and lifts the selected Access setting.
- The Work area launcher shows project icons and keeps search visible above a compact, scrollable project list.
- Tot opens on Linux using Wayland if it can’t connect to XWayland.
- A scheduled notification with an unconfirmed receipt no longer traps the host on an old version. The updater shows the specific reason if it has to wait.
- Start fleet updates from the sidebar and follow progress there. Tot waits for the hosting computer to come back before updating linked hosts, then restarts the paired desktop.

## 0.84.0 - 2026-12-03

GitHub published release `467287750` as Latest stable from `b95884b7e685015b1a25e33ff826b1f96bcab8a0` with twelve verified assets. [Tot 0.84.0](https://github.com/hapwi/tot/releases/tag/v0.84.0)

- Group registered Git repositories in Projects settings so one worker can edit related repositories together. Each worker gets its own checkout of every member.
- Conversation switches retain recent threads, in-progress reads and reading positions. Project chat reads the latest messages directly and shows activity as a send begins.
- The host saves messages received during a reconnect and can accept new chat when a scheduled notification is awaiting acknowledgement.
- The desktop remembers the host theme for cold launches. An icon at the bottom of the sidebar opens available updates. Coordinated updates can recover an accepted request after a connection drop, and Linux update helpers survive the old hosting service exiting.
- Checking for updates keeps the previous results, release notes and scroll position in place while the button shows progress.
- The composer opens the model picker in a popover. Saved prompts open above the composer, and inset image attachments open a larger preview. A failed message shows its reason beside Retry and Edit.
- Settings uses the same raised selection style as the sidebar, with refreshed project, persona and routine rows. Appearance confirmations appear at the top center of the window. The Usage provider list shows provider icons.
- Add a project from the sidebar and choose which computer to browse. The Work area launcher lists every project by recency and filters as you type. Team opens the selected project’s roster alongside Work area.
- Opening or selecting a new browser tab displays its start screen and parks the previous webpage.
- Browser annotations recover after interrupted drags and stay aligned when scrolling. The annotation toolbar and favorite editor use inset controls. The Work area slides in and out alongside chat, follows the system’s reduced-motion preference, and keeps its tabs when closed.

## 0.83.0 - 2026-12-03

GitHub published release `467233247` as Latest stable from `78b34adc98709bdb36afa587d50ba62d4f347ace` with twelve verified assets. [Tot 0.83.0](https://github.com/hapwi/tot/releases/tag/v0.83.0)

- Browse repository folders on the connected host, import T3 project registrations, edit project names, icons, actions and checkout defaults, and choose eligible worktrees to remove. Tot can open the project removal confirmation in the requesting window.
- Floating chat stays visible and interactive at the same position over native Mac browser tabs when moved or minimized.
- Keep Work area open alongside chat or In flight. Attach file references to drafts and browse recently used projects.
- The Rune composer shows the selected provider and model, with favorites, access and model options in the picker. Chat has more room and reports delivery failures inline.
- Refreshed provider settings, usage meters, inset controls, empty states and project changes. Usage now focuses on quotas, reset credits and account notices. Appearance saves use a toast.
- Settings can check and coordinate updates for the desktop and connected Tot hosts.

## 0.82.0 - 2026-12-03

GitHub published release `467182224` as Latest stable from `3ee5d4f2d58a86596c73bf5d166289802ffa2398` with twelve verified assets. [Tot 0.82.0](https://github.com/hapwi/tot/releases/tag/v0.82.0)

- Ask Tot to open a project, file, worker thread, or web page in the Rune window where you sent the message. Tot confirms when the requested view opens and reports if you switch away first.
- Desktop workers can receive photos and files with or without a message. You can paste an image alongside text and download attachments from Tot-owned project and worker conversations.
- Open a saved Brief document inside Work area, use the keyboard to open a file in its own tab, and submit a pull request comment with Command-Enter on Mac or Ctrl-Enter on Linux.
- Authorized agents can open, navigate, resize, capture and close their tabs on the desktop where you sent the request. Use Take control to pause agent interactions on a tab.
- Project files refresh while open. Follow repository-relative images and source-line links in Markdown, and toggle line wrapping in highlighted source and diffs.

## 0.81.0 - 2026-12-02

GitHub published release `467021565` as Latest stable from `ff792b1a15a28330d6567ccb4ef18b26f7b67975` with twelve verified assets. [Tot 0.81.0](https://github.com/hapwi/tot/releases/tag/v0.81.0)

- Closing the hosting desktop window keeps Tot available to paired devices. Use Quit Tot to stop hosting.
- On Mac, the Tot menu opens Settings or checks for updates even with the sidebar closed.
- The hosting desktop can execute a host update requested from a paired iPhone. Settings on that desktop uses the same coordinated installer for its bundled host. Paired desktop clients update their own app independently.

- The iPhone connection screen centers the Tot orb and puts scanning, pasting and pairing feedback beside the link field.
- iPhone Channels opens from the left and keeps the current chat and draft in place. Retry, Usage and Settings remain accessible during reconnection.
- In Tot chat, type `/` to address a project or persona or create a persona. Sender pictures identify replies in main chat. Messages sent directly to a project bot stay in its project conversation.
- Weather and other supported results render as native cards in the conversation. Wrapped drafts grow above the composer and dropping files shows the destination before attaching them.
- Tot remembers project visits and combines them with project activity on the host to order the sidebar after restart.

- The desktop sidebar keeps the same margin on both sides of the project list. Settings and Usage remain reachable when the list scrolls. Project names, role badges and status icons share one line in the conversation header.
- Desktop chat gives the last reply room above the composer. Reopening a conversation uses cached history while it refreshes, and project icon downloads no longer hold up a send. A delivery receipt appears as soon as the host accepts the message.
- Question cards show the question and its choices. The host preserves unanswered questions outside the recent history window, and Rune distinguishes an uncertain answer from one that is currently being sent.
- Desktop Work area puts browser pages and project tools on one inset tab strip. Wider windows can show chat alongside Work area, expand it, or keep the main conversation in Mini Chat. Usage and changed projects are available from the titlebar.
- The desktop composer supports attaching photos and files, choosing the lead model and its reasoning options, replying to a message, and saving a prompt for later.

- The desktop setup and recovery window now uses the workspace's look and your theme. Tot's animated orb sits above the choices, which stay centered in the window and below the macOS window buttons. In a short window, the choices scroll instead of being cut off. The orb shows activity while Tot connects, sets up or pairs. It pauses when the window is in the background and stays still when the system asks for reduced motion.

- A paired iPhone opens directly in Rune Tot chat. Attachments and dictation are available from the More menu.

- Project chats show your original message. Project bots recall relevant memory when needed and can answer questions about the checkout by reading its files directly.

- On iPhone, Tot restores a saved reading position when the message is available, shows worker results received while away, and dates the last sync during reconnection. Release cards identify the connected host version.

- Builds of Tot for a shared iPhone simulator now replace the previous Tot build in place without clearing its data.

- On iPhone, adding a speaker to the composer opens the keyboard after the transcript's current layout update.

- On iPhone, Dictate stays available beside Stop while Tot responds. Finishing dictation restores the composer controls without sliding them into place.

- On iPhone, Provider limits keeps the last reset credit count visible while checking for updates.

- On iPhone, a sent message now travels as one bubble. The bubble forms around your text in the composer and springs into its place in the conversation with a small settle. The text changes to its final layout while the bubble is moving, so nothing jumps when it lands.

- The iPhone app recognizes a Tot host update started on another device and keeps your place while chat reconnects and syncs.

- On iPhone, the composer names the project bot you’re messaging, including in VoiceOver, and keeps Tot’s own suggestions out of that draft. Worker rows show exactly who needs your approval.

- On iPhone, swiping left on a routine shows a red Delete control with a trash icon. Tap Delete to open the confirmation prompt.

- On iPhone, simple cards use compact rows with a single label, optional artwork and an aligned value.

- The iPhone browser floats its address controls at the bottom, leaving only the system status area above the page. The controls shrink as you scroll, and HTTP pages show a small orange icon inside the address pill.
- On iPhone, the composer measures the live draft so it can make room as soon as text wraps to a new line.
- The iPhone composer’s plus menu now shows only Photo library and Choose file.
- Sent photos stay visible in iPhone chat after the host confirms the message and appear above the text bubble.
- On iPhone, the Send button stays aligned with the composer controls while a sent message and its attachments leave the composer.
- On iPhone, the composer’s voice and stop icons fade in at the center of the button when a draft is cleared or sent.
- The photo-drop outline on iPhone follows the compact composer’s glass instead of extending into its side margins.
- On iPhone, the typing cursor appears once the composer has opened and disappears as the keyboard starts closing, without losing the draft.
- iPhone project-bot threads show the original message without internal worker details. Project and worker threads keep their place during refreshes and hide Jump to Latest when the last message is already visible.
- iPhone chat restores saved speaker names and icons, and keeps header heights steady as it reconnects.
- iPhone chat no longer shows message timestamps. Swipe right across a finished reply to respond, including replies just received in the live thread, or press and hold text to select a passage with the system selection handles.
- The iPhone project activity sheet uses clearer rows, project icons, and compact work status indicators.
- iPhone chat loads linked images in its authorized host session. Replies show the original sender and an image thumbnail instead of a raw Markdown link.
- Sending from history on iPhone returns to the latest message. The jump button uses the visible edge of the last message or card, so empty space above the composer doesn’t trigger it.
- Quoting a message on iPhone keeps the attached project and persona chips visible.
- The iPhone composer’s plus button stays sharp in both layouts and remains available while older messages load.
- The iPhone composer swaps the dictation waveform for the send arrow more smoothly when you start typing.

- On iPhone, the compact composer centers its placeholder. When you send, text lifts from the editor and finishes moving together with its bubble. The composer and keyboard stay open. Stop replaces Send when a response starts.

- Checking for host updates on iPhone keeps the screen steady. A host on the latest release shows “Tot is up to date” and its actual version.

- iPhone Host updates now shows installed and available versions, download progress, and restart status in one native screen. Tapping Install starts that version without a second prompt.

- iPhone dictation interrupts music playing from the phone while recording, including over Bluetooth or CarPlay. It can use hands-free microphones that iOS makes available. If it can’t access a microphone or hear enough speech, it tells you instead of silently closing.

- On iPhone, new messages and replies stay in view without a separate scroll when you’re already at the bottom. Reading older messages keeps your place.
- On iPhone, opening the keyboard keeps the latest message in view even after you scroll back down by hand.

- On iPhone, the composer no longer briefly expands again as the keyboard closes. The conversation and worker threads do less work during scrolling.

- On iPhone, streaming replies start sooner and plain text appears as it arrives. Result cards stay hidden until their data is ready.

- The iPhone composer’s controls and glass collapse together as the keyboard closes.

- iPhone chat uses SwiftUI’s native bottom bar so messages scroll behind the glass composer and continue beneath it.

- On iPhone, message text stays within the screen as it moves from the composer into chat.


- Project bots keep new requests separate from worker handoffs and receive worker blockers in the right assignment. A chat reply alone no longer settles a project worker.

## 0.80.0 - 2026-12-02

Published as [`v0.80.0`](https://github.com/hapwi/tot/releases/tag/v0.80.0) from `d892281d3800502ea85083196d0dde71b12eff80`. GitHub marked release `466410676` Latest stable with twelve verified assets.

- The sidebar button stays in the same place as the sidebar and Work area open or close. On Mac it sits beside the traffic lights. Click it or press ⌘B (Ctrl+B on Linux).
- Right-click a project in the Rune or web sidebar to pin or unpin it. On touchscreens, press and hold. Pinned projects stay at the top across devices connected to the same host, ordered by recent use.
- Rune shows sent messages immediately and keeps rapid sends in order. While a worker is running, a small animated indicator appears in the sidebar and beside “Working” in its thread. The Tot chat orb changes color with activity and respects reduced motion.
- The Rune Work area opens websites in horizontal tabs inside the desktop window. The same workspace includes project files, changes, changelogs, worker transcripts and simulator screenshots.
- Tot chat, the browser and Settings now share one native Rune desktop window. The Linux and Apple Silicon release packages include the local host and Node runtime.
- In Rune, **Load earlier** keeps your place in Tot chat, project conversations and worker threads. **Jump to latest** returns to the newest message.
- The Rune sidebar opens Settings and Usage in the same window. Chat and navigation follow the selected light and dark palettes. In flight groups workers by project and aligns their timers on the right.
- Open questions appear in a response drawer in Rune conversations and In flight. Answering a question clears it from both places after the host confirms.
- On the web, the channel sidebar stays reachable when the Work area fills the window. The Work area toggle stays in place as the panel opens and closes. Settings and question choices share the recessed styling and neutral keyboard focus ring.
- Open **Settings → Updates** to check for a desktop release, download it and choose when to install and relaunch. Host updates have a separate control.

## 0.79.0 - 2026-12-02

Published as [`v0.79.0`](https://github.com/hapwi/tot/releases/tag/v0.79.0) from `bd6b75f048253c39066da85532098329ceca1bd6`. GitHub marked release `466244909` Latest stable with twelve verified assets.

Project Channels brings conversations and active work into one workspace.

- Open **View → Project Channels** on desktop to see Main chat, a searchable project list and In flight. Projects move to the top when you open them or their agents do work.
- Open a project to see its conversation and team side by side. Worker rows show the task, provider icon, model and elapsed time. Timers stop when work ends. You can send a follow-up directly to a running worker when your device has permission.
- The sidebar keeps Usage at the foot of the project list and Settings in a gear button. Work Area opens your existing work tabs. Launcher actions sit in a recessed list, and the selected browser tab is raised inside a horizontal strip with even spacing.
- Local project workers can install dependencies and share the registered checkout. Foundry records local checkpoints and can discard one project’s saved work while preserving its files and other projects’ history.

## 0.78.0 - 2026-12-02

Published as [`v0.78.0`](https://github.com/hapwi/tot/releases/tag/v0.78.0) from `5d2438db9d8871af03b6b888976d6cd8ad0ecd76`. GitHub marked release `465791274` Latest stable with twelve verified assets.

- Foundry previews on hosts with system Tailscale and private Tot access share the hosting computer’s verified MagicDNS name and prefer the dev server’s own port. Managed terminal previews also use the host name when opened from a paired device.

- Tot recognizes the host’s installed Antigravity CLI and existing sign-in. A full-control paired Mac can finish Google sign-in from Settings. Usage includes local session history for the default Antigravity profile.

- Foundry opens the local project, including new source files in folders without Git. Project bots can start independent assignments concurrently and run setup commands for their workers.
- Project previews follow the project’s task runner. Vite+ projects launch with `vp run dev`, including projects that install dependencies with Bun. Foundry previews and checks can use packages installed in the workspace with Bun, pnpm, Yarn, or npm. The worker activity popover and Settings sidebar have fewer duplicate shortcuts.
- Event routines can match a nested field in the incoming event before starting work.
- Codex sessions expose Tot’s tools directly so project operations can run without the optional code-mode helper.

## 0.77.1 - 2026-12-02

Published as [`v0.77.1`](https://github.com/hapwi/tot/releases/tag/v0.77.1) from `5039a5cc8e5adc94e6a243296f2fb8fc6f7183f6`. GitHub release `465726294` was marked Latest stable with twelve verified assets.

- Foundry can open a new app from uncommitted working files and expand a partial import before edits begin.

- Project bots can find the checkout when a dev server has no Foundry assignment. The browser shows a verified private IP link when a running dev server rejects its Tailnet hostname.
- Project bots get clearer handoff guidance when an active worker owns a different task, so a decision about one part of a request can be handled while other work proceeds.

## 0.77.0 - 2026-12-02

Published as [`v0.77.0`](https://github.com/hapwi/tot/releases/tag/v0.77.0) from `9897d314cb9051157c26d45cae4122d52428c3ea`. GitHub release `465713001` was marked Latest stable with twelve verified assets.

- Ask your project bot to remove all secondary Git worktrees, including dirty or locked ones. Ask separately to delete local branches or include both in the same request. Tot keeps the main checkout.
- “Reset Foundry to main” stops the project’s workspace workers, clears their workspaces and private snapshots, and starts the next workspace from local main. Files shared with another project stay available there.
- Foundry opens a fresh preview faster. Workers can update a passage of text, create a file and remove a file in the same assignment.
- Short worker updates show the outcome first. You can expand the result for commit and check details.

## 0.76.5 - 2026-12-01

Published as [`v0.76.5`](https://github.com/hapwi/tot/releases/tag/v0.76.5) from `81374000cc7bdf193a7fe7a5b03a49abed08682c`. GitHub release `465567897` was marked Latest stable with twelve verified assets.

- Asking Tot to stop work and discard its Foundry snapshot can clean up the current worker’s workspace even after that worker has paused. A recent worker handoff identifies the target when older paused workers are still listed.

## 0.76.4 - 2026-12-01

Published as [`v0.76.4`](https://github.com/hapwi/tot/releases/tag/v0.76.4) from `bdae83403664e35e9762a914f58053fca88dc5ee`. GitHub release `465535154` was marked Latest stable with twelve verified assets.

- Project bots check accessible evidence for concrete questions and give a short answer with the result.

## 0.76.3 - 2026-12-01

Published as [`v0.76.3`](https://github.com/hapwi/tot/releases/tag/v0.76.3) from `f8776959a4030f7dadd616edbd21335ab208fa47`. GitHub release `465525982` was marked Latest stable with twelve verified assets.

- A combined request to stop editing and discard Foundry work can remove a workspace paused by that same request after its worker finishes stopping.

## 0.76.2 - 2026-12-01

Published as [`v0.76.2`](https://github.com/hapwi/tot/releases/tag/v0.76.2) from `b650b57752d82ed37f35ae75b553df19ccf9a436`. GitHub release `465502020` was marked Latest stable with twelve verified assets.

- Project leads default new edits to Foundry, including single-file changes. Tot recognizes project artwork declared in a plugin manifest when the conventional logo file is absent.

- Tot follows delegated result messages into their own run, including handoffs restored after reconnecting. Scheduled routines can finish from their recorded result turn and continue at the next provider reset.

## 0.76.1 - 2026-12-01

Published as [`v0.76.1`](https://github.com/hapwi/tot/releases/tag/v0.76.1) from `34b8b20dc441c59f9442b8305358985236bee874`. GitHub release `465479485` was marked Latest stable with twelve verified assets.

- Project bots can delete a requested file in their registered checkout. Codex project leads with edit access can also use their native tools to manage project files.

- On iPhone, image generation names the sender and shimmers while working. Linked generated images stay accessible without a second full preview when the reply includes a generated attachment.

- Full Access is honored for native project lead tools. Local checkout releases retain their pending edits during worker handoff.

## 0.76.0 - 2026-12-01

Published as [`v0.76.0`](https://github.com/hapwi/tot/releases/tag/v0.76.0) from `4dec944a9ab05406906adf128a4775b24d976d36`. GitHub release `464673716` was marked Latest stable with twelve verified assets.

- Project bots can make focused edits in their own checkout and save generated images there by default, while respecting an explicit approval setting.

- Image generation in a thread shows as one simple shimmering row that names who is making the image: the project bot, such as Hapstack, or Tot for its own work. When a finished reply links a generated image that is also attached, the image previews once and the attachment stays available as a file. Other images still preview.

## 0.75.1 - 2026-12-01

Published as [`v0.75.1`](https://github.com/hapwi/tot/releases/tag/v0.75.1) from `a8b6332dc82c6a50b37a8b3e8a7d9a0a33e79404`. GitHub release `464639756` was marked Latest stable with twelve verified assets.

- Project bots can read source at a release tag or exact commit to answer questions about shipped features.

- The activity card keeps even spacing when a project has no preview links.

- Tot routes Foundry cleanup to the named project. An empty project reports zero workspaces to delete.

## 0.75.0 - 2026-12-01

Published as [`v0.75.0`](https://github.com/hapwi/tot/releases/tag/v0.75.0) from `dc08959a8f469ad72669d690ab3687aaa9b91893`. GitHub release `464607236` was marked Latest stable with twelve verified assets.

- Ask the project bot to ship a named change and leave another out. Recovering saved worker edits now carries forward the original instructions and prerequisites.

- Foundry saves small snapshot revisions as file changes and compresses large file lists. Existing snapshots remain readable.

- Explicitly discarding a private workspace removes unsaved edits and temporary review copies. Automatic cleanup of finished work keeps edited copies.

- Workspace puts current changes and the running app first. Finished workspaces sit in a collapsed, paged history.

- A replacement worker can continue a withdrawn assignment’s saved edits. Project chat also reuses unchanged Foundry activity between refreshes.

- Foundry drops withdrawn changes when adding new work to a preview. A conflicting edit now pauses preview updates once per refresh and leaves unrelated handoffs queued for recovery.

- You can confirm a project-wide workspace cleanup by replying “delete it all” to the cleanup prompt.

- Project messages show “Tot is working” throughout sending, receipt and queuing.

## 0.74.1 - 2026-12-01

Published as [`v0.74.1`](https://github.com/hapwi/tot/releases/tag/v0.74.1) from `63fab2eb8a88309c31893e284b00f5b52c41ac0c`. GitHub release `464487473` was marked Latest stable with twelve verified assets.

Foundry keeps audits and cleanup moving without extra handoffs.

- Foundry audits continue in the same project chat while Tot is busy elsewhere. Tot picks up from the last page it checked.

- Ask Tot to get rid of all saved Foundry drafts in a project. Tot checks the entire history, tells you what it kept and why, and leaves active and paused work alone. If a retry is needed, Tot keeps its original results and leaves newer workspaces alone.

- When a project bot picks work back up on its own, routine progress stays in its project thread. The result still appears in the main chat.

## 0.74.0 - 2026-12-01

Published as [`v0.74.0`](https://github.com/hapwi/tot/releases/tag/v0.74.0) from `4899cf9f721a9e8ecdc7143ba0588ec2be414f01`. GitHub release `464326529` was marked Latest stable with twelve verified assets.

Foundry keeps workspace cleanup moving and makes the current preview easier to follow.

- Ask your project bot to delete saved Foundry drafts you're done with. Tot keeps project files and work that's still in use untouched.

- Tot and project bots lead with the answer, say what actually happened, and keep routine worker handoffs out of the conversation.

- Workspace uses the same layout as Pull Requests. The current preview and its changes are up front, with earlier workspaces in a separate history.

- Tot can check all saved Foundry workspaces without waiting for you to say “continue.” It can read long changes in parts, hide unused empty workspaces, and tell you why any workspace has to stay.

## 0.73.8 - 2026-12-01

Published as [`v0.73.8`](https://github.com/hapwi/tot/releases/tag/v0.73.8) from `3d723ac4c048135bf6df95a64fa5e7094e5e98dd`. GitHub release `464285876` was marked Latest stable with twelve verified assets.

- Tot can compare saved Foundry work with the current default branch or a release without opening another workspace. It tells you which changes are already included, which are still missing, and which files differ.

- The project bot can tidy Workspace history when asked. It hides finished work once it verifies the changes are already on the default branch. It preserves unsent changes and can restore archived entries. The Workspace view remembers your selection when you come back.

## 0.73.7 - 2026-12-01

Published as [`v0.73.7`](https://github.com/hapwi/tot/releases/tag/v0.73.7) from `b31469317ea37e6818ffb656954988ec65ba1e3d`. GitHub release `464185077` was marked Latest stable with twelve verified assets.

Tot keeps related work together and makes the workspace easier to follow.

- Related changes share one Foundry workspace and preview. The owner can make small edits directly and queue follow-ups without starting another worker.

- The preview stays steady while it refreshes and tells you which change it’s waiting for. Older workspaces are in a separate history, and worker rows show the provider and model when known.

## 0.73.6 - 2026-11-30

Published as [`v0.73.6`](https://github.com/hapwi/tot/releases/tag/v0.73.6) from `896a5473f58d0b57db2a42965c1f1fedbc551e64`. GitHub release `463977842` was marked Latest stable with twelve verified assets.

- An unanswered question from an unrelated older run no longer blocks a Foundry release you authorized in chat. Retrying the same clean reconciliation reuses its saved result instead of scanning the project again.

- When a Foundry workspace is already open for the same request, the project bot keeps working with its owner instead of starting a duplicate team.

- Foundry exports only the files that changed, so preparing a small review no longer copies the entire project into a temporary Git index.

- Project chats show when your message is sending or queued, and mark the bot as working only once it starts.

## 0.73.5 - 2026-11-30

Published as [`v0.73.5`](https://github.com/hapwi/tot/releases/tag/v0.73.5) from `cb0fff8f78ab1badc35b4d3d54d64a503af04b93`. GitHub release `463899453` was marked Latest stable with twelve verified assets.

- Project bots can take checked Foundry work straight to a pull request when you ask to ship in chat. No extra Workspace approval or Git worker is needed.

- The Workspace picker starts with current previews. Older workspaces are still available under Show older workspaces.

## 0.73.4 - 2026-11-30

Published as [`v0.73.4`](https://github.com/hapwi/tot/releases/tag/v0.73.4) from `b04b5d44c58fc14cd66e07e36a845ad029653860`. GitHub release `463309368` was marked Latest stable with twelve verified assets.

- Project bots can recover a blocked Foundry release in its existing workspace, even if the original worker has finished. Tot brings you the updated review without asking for write access or creating another workspace.

## 0.73.3 - 2026-11-30

Published as [`v0.73.3`](https://github.com/hapwi/tot/releases/tag/v0.73.3) from `356525e5e282f0e6d55da65f287b4f709529bbbf`. GitHub release `463261340` was marked Latest stable with twelve verified assets.

- When the default branch changes during a release, Foundry can carry reviewed work forward in the same workspace. Tot can resolve conflicting files there without asking for wider access or starting the work over. The original review stays intact.

## 0.73.2 - 2026-11-30

Published as [`v0.73.2`](https://github.com/hapwi/tot/releases/tag/v0.73.2) from `f43239cbe6b6823a375f84d85958b5df1f61f0e1`. GitHub release `463231768` was marked Latest stable with twelve verified assets.

- Foundry publication checks can use the project's installed npm dependencies when they match the reviewed lockfile. You can verify changes that need those packages without redoing preview approval.
- The Foundry Workspace tab opens on paired Macs and other devices with full control.

## 0.73.1 - 2026-11-30

Published as [`v0.73.1`](https://github.com/hapwi/tot/releases/tag/v0.73.1) from `d28e39df2f15aa8de0a26df89c1ec0b972094470`. GitHub release `463103847` was marked Latest stable with twelve verified assets.

Foundry makes it easier to find the right preview, see what workers are doing, and publish the changes you reviewed.

- The Foundry preview picker gives same-named workspaces distinct, stable labels so you can tell their previews apart.

- Foundry can prepare a finished, checked publication group without a second preview click when your original request explicitly asks Tot to ship without another preview review. Explicit review requests and holds still apply. A full fork publication includes the inherited reviewed changes.

- Project workers can request smaller Shared Work replies with only the file bytes or new discussion messages they need. Existing clients keep their current reply format.

- On desktop and web, reopening a project immediately shows its preview status. Project bots can report which workers are running, including nested workers, and which are paused or waiting for input.

- The host retires empty, disposable workspaces when their owner closes them. It keeps workspaces that still hold work or a saved preview.

- Project activity groups workers under their named workspace and shows when a preview needs recovery. Idle previews stay available from the project.

## 0.73.0 - 2026-11-30

Published as [`v0.73.0`](https://github.com/hapwi/tot/releases/tag/v0.73.0) from `238d3aa337c52cdca912f3fb6e97b9f8405966bd`. GitHub release `462891877` was marked Latest stable with twelve verified assets.

Foundry teams can coordinate in the workspace and see their development app running before the first handoff.

- Project bots can start a Foundry development server before the first handoff. Its output appears in Agent terminals, and the project activity card shows the running app and workspace status.
- Foundry teams start with the project’s tracked files. Contributors can message a teammate or the whole workspace, read earlier exchanges, and see each other’s proposed edits. The project bot can read that discussion.
- Project activity groups Foundry assignments under their project bot. The bot can open its running app directly in your browser.
- Foundry can start from an exact Git commit without changing the registered checkout. A withdrawn workspace with no recorded work can retry with corrected source and keep its earlier snapshot.
- Fresh project-bot worktrees and Foundry teams start from the remote default branch. Existing assignments keep their source, and a Foundry team can explicitly start from local edits or a release commit.
- Project bots can list their project’s pull requests and start local dev servers directly. They summarize completed assignments in their own replies. Expand **Worker details** to read the original reports and open the workers’ threads.
- Memory, provider, routine, and workspace settings use the same choice controls. Worker reports that explicitly say work is blocked show that status.

## 0.72.0 - 2026-11-30

Published as [`v0.72.0`](https://github.com/hapwi/tot/releases/tag/v0.72.0) from `0bed96701da1635d62e8fe0cf2780b4c1a668f8a`. GitHub release `462841754` was marked Latest stable with twelve verified assets.

- Foundry tracks project work in local, versioned workspaces.
- Review completed handoffs together in a stable development preview. On a Linux host with bubblewrap and local dependencies, run declared project commands and supporting services there. A watching dev server picks up eligible changes. Approve the source selection before preparing PRs.
- A workspace can track separate streams and prepare focused PR groups with their assignments, dependencies, checks and observed shipment history.
- Workspace review can prepare a private feature branch from a verified remote tip. Startup refresh and delivered-worktree cleanup preserve the local default branch and working files.
- Codex and Claude Agent can share a Tot-managed project workspace or work in separate ones. Project activity shows assignments, file ownership and pending reviews. Contributors receive their full brief and save changes locally. An owner can review a handoff, integrate it into a versioned snapshot, restore an earlier version and export reviewed changes to Git.

## 0.71.4 - 2026-11-30

Published as [`v0.71.4`](https://github.com/hapwi/tot/releases/tag/v0.71.4) from `746cf60a867c953b7c18d55134e5363c5711441e`. GitHub release `462815048` was marked Latest stable with twelve verified assets.

- Long worker updates now show the outcome first. Open Worker details for the full report, including checks and repository information.

## 0.71.3 - 2026-11-30

Published as [`v0.71.3`](https://github.com/hapwi/tot/releases/tag/v0.71.3) from `2b3ad6ff38320976d70582d66f4059bba603c658`. GitHub release `462799801` was marked Latest stable with twelve verified assets.

- Project bots can start and restart dev servers and watchers in Tot. The processes appear in the Terminals menu, where you can see and stop them.
- The browser’s Live pages list includes previews served through Tailscale, even when the local server uses a self-signed certificate.

## 0.71.2 - 2026-11-30

Published as [`v0.71.2`](https://github.com/hapwi/tot/releases/tag/v0.71.2) from `e7f8d6639dbc7723e83d92a4904e1bdef7e7cc27`. GitHub release `462783631` was marked Latest stable with twelve verified assets.

- Each active project has its own card above the composer. Open a project card to see its bot and workers. The blue orb appears on the assistant’s own card while it works.

## 0.71.1 - 2026-11-29

Published as [`v0.71.1`](https://github.com/hapwi/tot/releases/tag/v0.71.1) from `59ca3518de877a0639a5eccdefad008174e42f0d`. GitHub release `462747505` was marked Latest stable with twelve verified assets.

- When a project is working, the composer shows the project’s name and icon. A project named Tot appears as “Tot project” so you can tell it apart from the assistant.

## 0.71.0 - 2026-11-29

Published as [`v0.71.0`](https://github.com/hapwi/tot/releases/tag/v0.71.0) from `b877b2ba3bf459442044cf7ab00f85bc9256e8d2`. GitHub release `462733095` was marked Latest stable with twelve verified assets.

Tot puts live project activity behind one button and lets you steer a worker in its current thread.

- Open **Tot is working** to see the project bot and its workers, their reported model and effort, and the available controls.
- Follow-ups go to the worker already doing the work. Tot preserves your request when switching its model. If the worker cannot take a follow-up while it is running, Tot tells you.
- Save a model or another preference for one project. Its workers use that preference ahead of the workspace default.
- Open **Settings → Connect my phone** to create a pairing code.
- The simulator keeps its last available image during reconnection and offers a Mac connection check when the host is unreachable.
- Tot release cards show your running client version alongside the release.

## 0.70.1 - 2026-11-29

Published as [`v0.70.1`](https://github.com/hapwi/tot/releases/tag/v0.70.1) from `6ce20c7505d8cdccdfe8fe8ff246c854e647022c`. GitHub release `462708523` was marked Latest stable with twelve verified assets.

Tot’s iPhone simulator preview opens faster and responds more smoothly.

- The iPhone simulator opens with fewer startup steps. Its preview uses clearer video and switches feeds sooner when the live picture stalls. While reconnecting, it can show a still image. Dragging and scrolling stay responsive when pointer updates arrive quickly. The camera button still captures the full-resolution screen.

## 0.70.0 - 2026-11-29

Published as [`v0.70.0`](https://github.com/hapwi/tot/releases/tag/v0.70.0) from `915a103acaf795135f8ff4b1f127bd13583c7578`. GitHub release `462654657` was marked Latest stable with twelve verified assets.

Tot gives clearer answers in chat and keeps file previews up to date as you work.

- Tot gives its take when you ask what it thinks and explores ideas with you in both main and project chat.
- Project chat answers quick follow-ups directly. Status updates distinguish a step that has paused from work that's still running.
- When a worker report changes what Tot knows, Tot leads with the correction and tells you where the work stands.
- The open-source readiness review covers public distribution. Authorized private releases follow the regular release process.
- Files picks up new files and updates open previews without reloading the app. File previews and diffs follow Tot’s theme, and Changes shows additions and deletions on their source lines.
- Add new direct connections using the vendor's HTTPS MCP address. The built-in shortcuts are gone. Saved connections stay unchanged.
- The app includes Tot’s MIT license and notices for the PDF viewer, file diffs, and browser filtering.
- Project worker results appear separately from ordinary replies, including results from follow-up work sent to an already-running worker. Tot shows each result once after the current reply without waiting for the project bot to write a second summary.
- Links clicked in the picture-in-picture thread open in Tot’s Browser without closing the work area.
- The project pull request list shows GitHub author avatars and opens faster. Switching back to a recently viewed filter reuses its results.
- Project bots can start several workers in one turn when parts of a request can progress independently. Follow-up corrections go to the worker handling that part.

## 0.69.1 - 2026-11-29

Published as [`v0.69.1`](https://github.com/hapwi/tot/releases/tag/v0.69.1) from `28607404213fa8ecaa183c7035703a1448e49e60`. GitHub release `462204954` was marked Latest stable with twelve verified assets.

- Project bots assign edits, commands, previews and checks to worker threads. Main chat receives their updates as soon as the bot finishes writing them, including while a worker is still running.

## 0.69.0 - 2026-11-29

Published as [`v0.69.0`](https://github.com/hapwi/tot/releases/tag/v0.69.0) from `e9d2b2f910e474fa0be93ee996d795af88138b19`. GitHub release `462166311` was marked Latest stable with twelve verified assets.

Tot can preview and deliver files in chat, keep project memory current, and explain when your Claude timer will run.

- Tot handles its saved routines directly and identifies its own source repository for development work. Inspecting a Claude reset routine shows its usual window and the window behind its next scheduled run.

- Memory now shows current facts, changes that need your review, and searchable history by project. You can confirm, archive or restore a fact and close a commitment. Tot and project workers use current decisions and preferences. Commitments linked to a specific request follow its outcome.

- Handoffs shows the outcome of each worker run, including retries and held requests. Steering a running worker no longer adds a second handoff.

- Preview a file as soon as you attach it, while it sends, or from an older conversation. Chat images and videos also have a Download button.

- Files in the conversation show as cards with an icon and colour for their type, plus their kind and size. Clicking one opens it inside Tot instead of an external browser, where it couldn't open. PDFs render page by page with zoom. CSV and TSV files show as tables, Markdown and HTML have Preview and Source views, and code, JSON and text are syntax-highlighted. Images, audio and video play inline. Every file has a Download button. Word, Excel, PowerPoint and archive files offer a download instead of a preview.

- Tot can create files for you. When you ask for a report, an export or a document, Tot writes it in its workspace and hands it over as a file card you can open and download: PDF, Markdown, text, CSV, JSON, HTML, code, Word, Excel, PowerPoint, ZIP, audio or video. It can only share files from its own workspace.

## 0.68.0 - 2026-11-29

Published as [`v0.68.0`](https://github.com/hapwi/tot/releases/tag/v0.68.0) from `8cca6e731cfe9aa3cf18ddb6a150e28489dd2284`. GitHub release `462131025` was marked Latest stable with twelve verified assets.

Tot starts learning how you work and where each project is heading, and project pull requests open inside the app.

- Tot learns as you work. When you mention a preference, a decision, a commitment or where a project is heading, Tot saves it without asking, in the main chat and in project bot conversations. Facts come only from your own words. Tot's own conclusions are labelled as observations.

- Project bots and the workers they start now begin with what Tot has learned: how you like work done, plus that project's direction, decisions and open commitments. Your assignment and the repository's rules still take precedence.

- Finished worker results are added to the project's history. The worker's own decisions and anything left unfinished are labelled as the worker's.

- Settings → Memory shows everything Tot has learned, about you and about each project, with where each fact came from. You can edit any fact, which counts as a correction, or forget it. Tot won't quietly relearn a forgotten fact from older messages.

- Each project has a new **Brief** tab. It shows the project's direction and decisions, work in progress, suggested next steps, recent results, the pages and visuals Tot made for the project, and observed token use. Suggestions only start work when you choose **Ask Tot**.

- Settings → General has a **Your name** field showing what Tot calls you. Tot still asks once when you first chat. You can change your name here or in chat at any time, and a name you set yourself isn't overwritten by Tot's guesses.

- Project pull requests now open inside Tot. Each project's Pull requests view lists open, merged and closed PRs with search, checks, review state and size. Opening one shows its description and conversation, changed files with full diffs, checks and commits. From there you can comment, approve or request changes, mark it ready, close it, or merge it. A merge only goes through if nobody has pushed since you opened the PR. Tot reads and acts through the GitHub CLI sign-in on the host.

- Tot removes a finished worker's leftover checkout and its local branch when that work already lives on another pushed branch. This happens, for example, when several worker branches are combined into one pull request. Work that exists only on the local branch is still kept.

## 0.67.4 - 2026-11-29

Published as [`v0.67.4`](https://github.com/hapwi/tot/releases/tag/v0.67.4) from `4f84a574e4bf021defac63cf308437f3de3923bd`. GitHub release `462108179` was marked Latest stable with twelve verified assets.

- After an update or restart, the desktop app no longer sits on an empty window while your conversation restores. Chat no longer waits for a full read of past replies before it appears, and "Loading conversation…" appears if restoring takes more than a moment.

## 0.67.3 - 2026-11-29

Published as [`v0.67.3`](https://github.com/hapwi/tot/releases/tag/v0.67.3) from `0a8fb2dc0be9ba9052c6947c5690e5eb948d7574`. GitHub release `462054308` was marked Latest stable with twelve verified assets.

Tot keeps finished work organized locally and makes it easier to see what still needs attention.

- Workers save their own checked changes in a local commit before handing them off. Changes that must stay uncommitted are called out. Nothing is pushed by default.
- Cleanup reports check linked worktrees for local changes and finish automatically when a verified branch no longer exists on the remote.
- Background sync keeps your view of the remote default branch current without disturbing your open checkout or rewriting local commits.

## 0.67.2 - 2026-11-29

Published as [`v0.67.2`](https://github.com/hapwi/tot/releases/tag/v0.67.2) from `9fcd06fbced9fec11c71d6c89c1a436530254635`. GitHub release `462019330` was marked Latest stable with twelve verified assets.

- Tot no longer opens to a blank desktop window when chat loads. After an update, it opens as soon as the verified host’s page is available and restores your conversation inside the app.

## 0.67.1 - 2026-11-29

Published as [`v0.67.1`](https://github.com/hapwi/tot/releases/tag/v0.67.1) from `d10117023dc5cfb112c520c193ffa070df0f0692`. GitHub release `462010130` was marked Latest stable with twelve verified assets.

Tot Desktop restores chat more reliably after updates and keeps an unused local default branch up to date.

- Desktop updates keep chat loading while the update screen covers it. If chat takes more than eight seconds after the host and page are ready, Tot opens anyway and finishes syncing in the app.
- Tot keeps your local default branch current after merges and during background Git refreshes, even while you work on another branch. It leaves open checkouts and unmerged local commits untouched.

## 0.67.0 - 2026-11-29

Published as [`v0.67.0`](https://github.com/hapwi/tot/releases/tag/v0.67.0) from `55365795dbee8fe26ac6efd77f02566ec88c5d87`. GitHub release `461950468` was marked Latest stable with twelve verified assets.

Tot keeps chat in place through host updates, makes project conversations clearer, and recovers earlier findings and interrupted handoffs.

- Project bot messages to Tot recover after a temporary interruption. Worker reports and project bot messages reuse the original delivery when retried, without duplicating messages or restarting stopped work.
- Tot, project bots, and workers can recover earlier findings from their own conversations for follow-up questions, so they don’t have to repeat research they already reported.
- Settled worker threads stay in history. Tot starts a fresh thread for new work and passes along the useful context and checks. Project bots keep local edits in view when choosing a checkout, and verified cleanup covers their delivered worker worktrees too.
- Pull request watches keep reporting checks and merges when review comments are temporarily unavailable, and keep trying through connection outages.
- Paired browsers and desktops recognize when another device starts updating their Tot host. Chat keeps its place through the restart and shows that it’s syncing until the conversation is ready.
- Desktop updates show what Tot is doing during the restart and reopen chat only when the conversation has synced and is ready to display. If recovery takes longer, you can retry or open Tot when the host is back. On Linux, Tot finishes unpacking the update before taking the host offline.
- The desktop and web `/` picker keeps your place when you move quickly between app references, projects, and personas. Arrow keys and Enter work without having to reopen it.
- In desktop and web chat, the composer names the project bot you’re messaging. Its activity pill groups its workers underneath it and shows when someone needs your answer or approval.
- Worker results load faster from long threads. Tot looks up the run directly instead of rereading the whole conversation.

## 0.66.0 - 2026-11-28

Published as [`v0.66.0`](https://github.com/hapwi/tot/releases/tag/v0.66.0) from `253dd64c0d47e7a5f0f8388402b2e65c969ca8cb`. GitHub release `461396951` was marked Latest stable with twelve verified assets.

Tot Desktop can reuse a single site’s sign-in and open a page in a resizable floating window.

- Import a single site’s sign-in session after using your regular browser with 1Password or a passkey, without importing the whole profile.

- Float page opens a separate resizable browser window. Video picture-in-picture only opens for a playable video. Browser controls are grouped, and private sign-in stays in the menu.

- On desktop, the Tab hint follows the end of a composer suggestion when the text wraps.
- Project icons appear or update while Tot is open. A project with no usable icon keeps its folder.

## 0.65.0 - 2026-11-28

Published as [`v0.65.0`](https://github.com/hapwi/tot/releases/tag/v0.65.0) from `82cb6d8ed40f1c55622150661b35dc4df8ea30cb`. GitHub release `461170746` was marked Latest stable with twelve verified assets.

Tot can report what happened yesterday across your registered projects and paired Tot hosts, including projects that couldn't be checked.

- Routines use their saved timezone and scheduled date, even if they start late.
- Overviews include completed project-bot summaries without starting extra bot runs. GitHub PR outcomes use the actual merge time and show which PRs with activity that day were still unmerged at the cutoff.

## 0.64.1 - 2026-11-27

Published as [`v0.64.1`](https://github.com/hapwi/tot/releases/tag/v0.64.1) from `b1e1346511a7b9a8fdae6f3bc840674bde117233`. GitHub release `461135075` was marked Latest stable with twelve verified assets.

Tot has smaller desktop downloads and more reliable iPhone simulator viewing on local and remote Macs.

- Desktop downloads and installations are smaller without dropping provider or terminal support.
- The Simulator picker uses Tot’s standard menus and lists available iPhones before their first boot. Paired physical phones stay out of the list.
- The Simulator viewer tries another video connection when the first one fails and shows the latest frame even while the screen is still.
- If agent tools fail to start on a remote Mac, the live viewer stays connected. Tot explains common startup failures and tells agents how to install a Simulator build on the selected Mac.

## 0.64.0 - 2026-11-27

Published as [`v0.64.0`](https://github.com/hapwi/tot/releases/tag/v0.64.0) from `22838ed4f038e1abab4db2a8aa2d6e6db16ada71`. GitHub release `461089472` was marked Latest stable with twelve verified assets.

Tot shares the same skills across providers and makes it easier to connect a Mac and see what the simulator needs.

- Tot, personas, project bots and workers can share one skill library, whether they use Codex or Claude. Import a whole skill folder to keep its instructions, references and scripts together.
- Scheduled persona jobs reload their saved skill and shared rules. Workers keep the pinned Hapstack instructions when you follow up.
- Connect a Mac for iOS testing with its Tailscale hostname and Mac username. Tot shows when Xcode is setting up the runtime and tells you when the Mac needs more disk space.

## 0.63.1 - 2026-11-26

Published as [`v0.63.1`](https://github.com/hapwi/tot/releases/tag/v0.63.1) from `f884d1f1f724355e89d5ec3e6da03e0b432100db`. GitHub release `459955587` was marked Latest stable with twelve verified assets.

- Custom visuals from personas and project bots now appear in the main chat instead of staying in their own threads.
- Simple cards on desktop show one label, optional artwork and an aligned value per row, with a subtle divider.

## 0.63.0 - 2026-11-26

Published as [`v0.63.0`](https://github.com/hapwi/tot/releases/tag/v0.63.0) from `4f5fdd942fe69d0b1f6161f5b48fc635716d125c`. GitHub release `459888160` was marked Latest stable with twelve verified assets.

Open an iPhone simulator beside chat and watch Tot test an app without installing it on your phone.

- Choose **Work area → + → Simulator** to connect to Xcode on this Mac or a Mac over SSH. Tot, project bots, and workers can use a simulator you already opened.

- Tap, type, rotate, or attach a screenshot from the Simulator tab. Closing the tab ends the selected session.

- Tot on Linux uses the new rounded icon and refreshes the dock icon after AppImage updates.

## 0.62.3 - 2026-11-26

Published as [`v0.62.3`](https://github.com/hapwi/tot/releases/tag/v0.62.3) from `a1d6133e4a840d3cde029bc796a7629333b5258e`. GitHub release `459153587` was marked Latest stable with twelve verified assets.

Responsive browser screenshots show the page at the requested layout, and Live pages are ready sooner on New Tab.

- Responsive screenshots wait for the page to paint and show the fitted page without the extra empty space.
- The desktop work area can’t shrink narrower than the conversation’s minimum width.
- Live pages are ready sooner in the browser’s New Tab page. Known pages show while Tot checks for newly started servers.

## 0.62.2 - 2026-11-26

Published as [`v0.62.2`](https://github.com/hapwi/tot/releases/tag/v0.62.2) from `dcdd5fe9f017b4cb841cdd6eef39790752193ad2`. GitHub release `459102701` was marked Latest stable with twelve verified assets.

Desktop browser tabs stay steady during navigation, and browser errors no longer get stuck on screen.

- You can dismiss desktop browser errors, and temporary warnings clear on their own. Reload stays disabled while a worker controls the tab.
- Desktop browser tabs stay in place as you switch pages, and keep their icon while another page on the same site loads.

## 0.62.1 - 2026-11-26

Published as [`v0.62.1`](https://github.com/hapwi/tot/releases/tag/v0.62.1) from `cc21dcb9ada461c1d1d81738c11494919ff6741a`. GitHub release `459057169` was marked Latest stable with twelve verified assets.

- Tot shows current weather and forecasts in a compact card, even when you only ask for the temperature. Other quick answers stay in plain text.

## 0.62.0 - 2026-11-25

Published as [`v0.62.0`](https://github.com/hapwi/tot/releases/tag/v0.62.0) from `17979c3897d1b3c9dc1725965ed7014cbc574256`. GitHub release `459040769` was marked Latest stable with twelve verified assets.

Tot keeps simple answers short, makes room for custom visuals when they help, and polishes suggestions in narrow desktop chat.

- Tot answers simple questions in plain text. When a comparison, chart, or dense result benefits from a visual, Tot can design one to fit the answer without repeating the same facts in prose.

- On desktop, suggested replies line up with the cursor. The quieter Tab hint stays visible on the first line in narrow chat and picture-in-picture.

## 0.61.0 - 2026-11-25

Published as [`v0.61.0`](https://github.com/hapwi/tot/releases/tag/v0.61.0) from `ecc48aa914268b0456b8eae50014c10b23943fea`. GitHub release `458517388` was marked Latest stable with twelve verified assets.

Browse pull requests in the work area for projects you’ve added to Tot.

- Open a project’s Pull requests tab in the work area to browse its open, merged, and closed PRs. Tot’s PR lookups stay within projects you’ve added to Tot.

- New branches that Tot names automatically use `tot/` by default. Existing branches and custom naming settings stay unchanged.

## 0.60.2 - 2026-11-25

Published as [`v0.60.2`](https://github.com/hapwi/tot/releases/tag/v0.60.2) from `5dc13a7e3d313f1d556d2789da784c290be585f9`. GitHub release `457776908` was marked Latest stable with twelve verified assets.

Tot browses more reliably without opening duplicate tabs, and picture-in-picture chat stays steady while you work.

- Tot, project bots, and workers scroll the page they’re already on and wait for embedded panes to settle before inspecting them. Clicks outside the visible page are rejected.

- Tot reuses its own tab when checking different sections of a site. It opens a separate tab when both pages need to stay open, and leaves your tabs alone.

- In expanded picture-in-picture chat, messages scroll behind the activity row and composer just like in the main chat.

- Model selection, saved prompts, and other popovers open without resizing minimized picture-in-picture chat.

- The Send button fades to its inactive color without flashing a spinner during a brief submission.

## 0.60.1 - 2026-11-24

Published as [`v0.60.1`](https://github.com/hapwi/tot/releases/tag/v0.60.1) from `55ca8d8b266348292bd75423d4484c1b6466c510`. GitHub release `457734188` was marked Latest stable with twelve verified assets.

- On Mac, move the pointer to the top edge of the window above the browser to reveal its toolbar. The toolbar and page stay inside the work area’s rounded corners.

## 0.60.0 - 2026-11-24

Published as [`v0.60.0`](https://github.com/hapwi/tot/releases/tag/v0.60.0) from `025501dcf07df3e0846262bf4687efe92cc864e1`. GitHub release `457656780` was marked Latest stable with twelve verified assets.

This update adds work area shortcuts, improves the floating Mac toolbar, and lets project bots resume workers after provider limits reset.

- Project bots can arrange for a rate-limited worker to resume in the same thread and checkout when its provider resets. You can choose another provider if there is no confirmed reset.

- Expand the work area, hide the browser toolbar, annotate the page, or attach a screenshot to the composer with keyboard shortcuts. The controls show their shortcuts.

- The worker header shows the active run’s recorded reasoning effort. When you change worker models, Tot saves a concrete effort with the new selection.

- On Mac, the floating browser toolbar stays open across its full hover area. Expanding or restoring the work area updates the page behind it and keeps the corners clipped.

## 0.59.1 - 2026-11-24

Published as [`v0.59.1`](https://github.com/hapwi/tot/releases/tag/v0.59.1) from `b0c83b8b6f3e7ca58c0df1b9e201eb585f724d36`. GitHub release `457626014` was marked Latest stable with twelve verified assets.

This update fixes the Mac browser preview and removes built-in usage analytics.

- On Mac, websites stay inside the work area when you open the device toolbar or change the preview size.

- Tot no longer includes usage tracking. Troubleshooting logs and diagnostics stay on the host.

## 0.59.0 - 2026-11-24

Published as [`v0.59.0`](https://github.com/hapwi/tot/releases/tag/v0.59.0) from `a27ece1f4786252a2e2481b3c6a68589e09aeca8`. GitHub release `457233685` was marked Latest stable with twelve verified assets.

- Ask Tot which pull requests merged on a given day across your registered repositories. Tot uses your requested timezone and reports any gaps in coverage.

- Project agents can find pull requests in their repository, including ones that haven’t been linked to a thread.

## 0.58.1 - 2026-11-24

Published as [`v0.58.1`](https://github.com/hapwi/tot/releases/tag/v0.58.1) from `8d004d56e409430b087ba6c11fad2e80c3a92e60`. GitHub release `456634724` was marked Latest stable with twelve verified assets.

- Resized browser previews on Mac stay within their frame and keep the resize handles reachable.

- The work area opens even when it has no tabs. Choose New tab or Open project from the empty state.

## 0.58.0 - 2026-11-24

Published as [`v0.58.0`](https://github.com/hapwi/tot/releases/tag/v0.58.0) from `7713f379925fc630971c8c0f74e5271fb390a917`. GitHub release `456600094` was marked Latest stable with twelve verified assets.

- Click or tap a project bot’s or persona’s name in chat to make it the composer’s only recipient.

- On iPhone, the slash menu shows projects first and Backspace at the start of the composer removes the last recipient.

- Live Pages loads sooner on new tabs and shows running previews in compact rows with project icons, short page names, and private Tailnet links.

- Bot replies use verified Tailnet links for running previews that belong to their project.

- Closing the last tab leaves the work area open with its launch options.

- The browser control banner says when a worker is using the tab.

- The Mac browser toolbar stays out of sight until you hover at the top and opens over the page without shifting it.

- Slash commands open above the minimized mini chat without expanding the chat.

- Browser workers can reload their current tab after a page error, and saved screenshots no longer wait for a page inspection.

## 0.57.1 - 2026-11-24

Published as [`v0.57.1`](https://github.com/hapwi/tot/releases/tag/v0.57.1) from `d47011928a49580e8f22d982d0d7f7d49a329658`. GitHub release `456539418` was marked Latest stable with twelve verified assets.

- Press Backspace at the start of the composer to remove the last slash chip, including a selected project.

- The composer’s slash menu shows projects before personas and keeps the highlighted choice in view as you use the arrow keys.

## 0.57.0 - 2026-11-24

Published as [`v0.57.0`](https://github.com/hapwi/tot/releases/tag/v0.57.0) from `f6eb199cebc25fe8e39fa1826afb712f1cafd963`. GitHub release `456519947` was marked Latest stable with twelve verified assets.

- New browser tabs list live web previews above Recent pages. Tot and its agents use the same Tailnet links when sharing previews.

- The terminal menu removes exited sessions automatically while keeping their output available to workers.

- Agent browser tabs fit the work area by default. Explicit device emulation stays available for responsive checks.

## 0.56.3 - 2026-11-24

Published as [`v0.56.3`](https://github.com/hapwi/tot/releases/tag/v0.56.3) from `ae8bb1eb7b14a87be4068c70be0dfdaff8dad7ae`. GitHub release `456492199` was marked Latest stable with twelve verified assets.

- Composer activity cards show elapsed time only in their popovers, including Tot’s own working card.

- The composer’s slash picker has a clearer outline and a more visible highlighted row.

## 0.56.2 - 2026-11-24

Published as [`v0.56.2`](https://github.com/hapwi/tot/releases/tag/v0.56.2) from `4d3abb7b4fa26caeade1431318dd4408f6487de4`. GitHub release `456427149` was marked Latest stable with twelve verified assets.

- The project bot activity popover has even padding above and below its rows.

- On Mac, the hover toolbar matches the pinned toolbar's color and sits flush against the browser page.

- Browser agents use their own tabs, even when you have the same page open. Sharing a tab you opened requires your explicit request.

## 0.56.1 - 2026-11-24

Published as [`v0.56.1`](https://github.com/hapwi/tot/releases/tag/v0.56.1) from `53b5b4391c3dc65a4f2d2c59aec35c32404da716`. GitHub release `456405076` was marked Latest stable with twelve verified assets.

- On Mac, the browser page stays below the floating toolbar when you reveal it by hovering.

## 0.56.0 - 2026-11-23

Published as [`v0.56.0`](https://github.com/hapwi/tot/releases/tag/v0.56.0) from `8c62b21c82922b63d821702ddb965bebb704ff5d`. GitHub release `456381602` was marked Latest stable with twelve verified assets.

Tot can watch pull requests across agent roles, and browser workers use fewer screenshots and reuse tabs within a task.

- Routine browser actions use lighter text and control observations. Visual interactions and explicitly requested screenshots still return images.

- Browser tabs name their controlling agent and keep its badge blue while selected. Tot recognizes takeover and observes the same page after handback.
- The composer's Tab shortcut hint has a clearer border and text.

- Tot, project bots, and personas can watch pull requests and report changes in chat. Project workers can start watches for their project bot. Watch updates distinguish CI failures, approvals needed, and merged or closed pull requests.

- Tot reuses a matching browser tab for the current task and ignores duplicate requests to create the same desktop tab.

- On Mac, the hidden browser toolbar has a dedicated top-edge handle to reveal or pin it without opening a new tab.

- Thread result cards omit lookup timestamps, and live scores show without a status badge.

## 0.55.2 - 2026-11-23

Published as [`v0.55.2`](https://github.com/hapwi/tot/releases/tag/v0.55.2) from `98cbe8b161e5b3211037fa4aa391c1c3b9926bcb`. GitHub release `456016965` was marked Latest stable with twelve verified assets.

The Mac browser toolbar is easier to reveal, and the window buttons stay out of the way in expanded view.

- On Mac, hovering at the top of the browser reliably reveals the hidden toolbar. Expanded work area views hide the window buttons until you return to chat or the split view.

## 0.55.1 - 2026-11-23

Published as [`v0.55.1`](https://github.com/hapwi/tot/releases/tag/v0.55.1) from `fc9a802b5ccaa81230291f5234f13ffc1476adc1`. GitHub release `455987828` was marked Latest stable with twelve verified assets.

The browser’s screenshot button resets after a copy, and iPhone project activity is easier to open and read.

- The browser screenshot button returns to the camera icon after confirming a copy.
- On iPhone, the activity card stays compact without a timer. Project activity includes the project bot, and threads open without resizing or darkening the activity sheet.

## 0.55.0 - 2026-11-23

Published as [`v0.55.0`](https://github.com/hapwi/tot/releases/tag/v0.55.0) from `74977af758f93953dd2fa0f15f33dddfb30cc807`. GitHub release `455301749` was marked Latest stable with twelve verified assets.

Tot can route requests to specialists and track delegated work. Browser checks can inspect the layout in the same call that resizes the tab.

- Tot can resize and inspect a browser tab in one call. Browser observations report the CSS viewport and horizontal overflow.
- Tot can match requests to a specialist using configured expertise and approved project topics. Thread handoffs show the owner, status, result, and scoped stop controls.
- Project bots can start dependent work from a completed worker’s verified commit in a fresh worktree.

- Tot posts a completed worker’s update in chat even when the project bot starts follow-up work.
- Project bots reuse worker status, skip old handoff lookups during routine calls, and fetch the project snapshot once when listing terminals.

- Recent pages keeps long addresses and row highlights within the list.
- The browser toolbar stays visible on Tot’s tabs. On Mac, the toolbar appears above the responsive preview when revealed on hover.
- Opening the terminal popover keeps the browser page at its current size, including on Retina displays.

## 0.54.4 - 2026-11-22

Published as [`v0.54.4`](https://github.com/hapwi/tot/releases/tag/v0.54.4) from `bee73f90d1eac1916531c739c688c875f1af334a`. GitHub release `454998421` was marked Latest stable with twelve verified assets.

The composer keeps showing active project workers, and the browser toolbar is easier to see on hover.

- The browser toolbar is easier to distinguish from the page when revealed on hover. A thin divider marks its lower edge.
- The activity card above the composer stays visible while a project worker runs, including when Tot refreshes repository details.

## 0.54.3 - 2026-11-22

Published as [`v0.54.3`](https://github.com/hapwi/tot/releases/tag/v0.54.3) from `2bd41623538c1c58e7884a916c6b608a24e52315`. GitHub release `454964889` was marked Latest stable with twelve verified assets.

Worker results arrive automatically, and the browser toolbar meets the page flush when it appears on hover.

- Old project-bot replies stay in their project threads when Tot catches up. Workers exchange native messages with their project bot, and the final report arrives automatically.
- Tot checks the project and modes from the thread list before sending a project-bot message, so preparing a send no longer loads conversation histories.
- Thread activity shows a spinner and “Working…” during a live turn, and a checkmark when the activity finishes.
- Hidden browser tabs slow down when idle. Active browser automation keeps its tab responsive.
- Brave Search uses the browser’s appearance for its initial canvas while the site’s styles load.
- The browser toolbar matches the browser frame and meets the page flush when revealed on hover.

## 0.54.2 - 2026-11-22

Published as [`v0.54.2`](https://github.com/hapwi/tot/releases/tag/v0.54.2) from `c3be3fc34d012d08c39962788f8a69a8fbb1a4da`. GitHub release `454930947` was marked Latest stable with twelve verified assets.

Project bots report completed work back to chat and keep their activity card visible while work is running.

- Project bot threads show your request without reposting the bot’s operating instructions after an update.
- The project card says “is working” while the bot or a worker is active. Elapsed times are in the popover.
- Project bots can report finished work back to chat even after newer messages push the original request out of view.
- Workers use Tot’s browser and look for an already-open tab when a request depends on a signed-in page. A slow accessibility scan can still return readable page text.

## 0.54.1 - 2026-11-22

Published as [`v0.54.1`](https://github.com/hapwi/tot/releases/tag/v0.54.1) from `1cbed44c89a0c00fdf806ae7af8ef20dd969199e`. GitHub release `454913681` was marked Latest stable with twelve verified assets.

Project bots can restart development servers during worker handoffs, worker cards stay visible through reconnects, and Recent pages are easier to click.

- Project bots can start and restart dev servers while a worker handoff is queued.
- The worker activity card stays visible when Tot reconnects while workers are still running.
- Recent pages on the browser’s new tab have more padding and larger click targets.

## 0.54.0 - 2026-11-22

Published as [`v0.54.0`](https://github.com/hapwi/tot/releases/tag/v0.54.0) from `2527c9649920729eee2e9abc6a5cf2dae1411128`. GitHub release `454891619` was marked Latest stable with twelve verified assets.

Switch a worker’s provider mid-task, see completed work in main chat, and annotate open browser dialogs.

- New project workers default to High reasoning on models that support it. Desktop worker threads show the recorded effort and can hand off the same task to another provider, model or effort.
- When you change the reasoning effort of a running worker, Tot pauses it and resumes the same work using your new setting.
- Project bots relay late worker results to the main conversation even if their initial reply has already appeared.
- The annotation field can take focus inside an open webpage dialog without dismissing it.
- iPhone chat and worker threads keep the reader in control when scrolling away from the latest message.

## 0.53.2 - 2026-11-22

Published as [`v0.53.2`](https://github.com/hapwi/tot/releases/tag/v0.53.2) from `02cac166a64a88727be7e1dfbe82a9088fdfbba5`. GitHub release `454861995` was marked Latest stable with twelve verified assets.

- Desktop browser tabs can open again as soon as Tot reconnects after an update.
- Tot confirms messages that reached a project bot even when the send request times out.
- The empty Terminals popover shows only the status label.
- Project bots show their own status above the worker list. The badge counts only workers, and Tot's background follow-through checks stay out of the foreground timer.
- Worker handoffs keep the original project request attached and wait for the project bot's current reply to finish. Independent project changes can start in their own threads.
- The project bot keeps its worker assignment data out of the conversation display.
- Workers can hand off the same desktop development preview when its owner is idle. Temporary worker tabs close after use.
- The desktop browser uses themed menus and clearer Tot tab badges. The camera menu keeps the preview in place, and the toolbar stands out when revealed.
- Worker headers show the model and recorded reasoning effort, with live tool names in the activity log.

## 0.53.1 - 2026-11-22

Published as [`v0.53.1`](https://github.com/hapwi/tot/releases/tag/v0.53.1) from `da616e22d768c0eb0655eeed6ed5c6b1d0c91d87`. GitHub release `454836046` was marked Latest stable with twelve verified assets.

The desktop browser opens with the right appearance, and project activity is easier to follow.

- Brave Search starts with the browser's appearance, and hovering over browser controls keeps the page interactive.
- Browser toolbar menus keep the floating chat in place when they open away from it.
- The main and floating chat composers use a clearer send icon.
- Project bots get their worker assignments and thread IDs with each follow-up, and can read their existing results while the original request is held.
- Project bots show when they are waiting for workers. The activity popover distinguishes the project bot from its workers and shows each thread’s own timer.
- The desktop browser fills the rounded pane edge to edge when the toolbar is hidden. Hover at the top to reveal the controls.
- Interacting with embedded content farther down the page keeps the hidden browser toolbar out of the way.
- Thread headers span the work area, with a compact status line and model and pause controls grouped on the right.
- Closed tabs from earlier sessions no longer block opening a browser tab on a connected desktop.
- Tot forgets a tab as soon as the desktop confirms it closed, including tabs closed during a disconnect.

## 0.53.0 - 2026-11-22

Published as [`v0.53.0`](https://github.com/hapwi/tot/releases/tag/v0.53.0) from `8e83b4707a7af60841ee3d3cb781ffd25d088333`. GitHub release `454778679` was marked Latest stable with twelve verified assets.

- New project workers default to GPT-6.2 Sol when it is available. Explicit model choices still apply.
- Long shell commands in worker activity shorten to fit and keep the activity label on one line.
- Pause a worker, change its next model, and resume it in the same Tot thread.
- Tot and project bots can send a follow-up with a chosen model in the existing worker thread.
- Resuming a worker releases the messages held by its pause. Held follow-ups report that they are waiting.
- Corrections to the current project worker steer its active run when it can accept them.
- Direct messages to a busy project bot can steer its current turn and keep their own request receipts.
- Restore the hidden browser toolbar from the top edge, the keyboard, or the page's context menu. In expanded view on Mac, the window buttons move out of the way of the page.
- Project icons stay visible while their replacements load.

## 0.52.2 - 2026-11-22

Published as [`v0.52.2`](https://github.com/hapwi/tot/releases/tag/v0.52.2) from `8ca0b70045b1b405e7a93aa7c34d57ad92341d7c`. GitHub release `454745317` was marked Latest stable with twelve verified assets.

- Project workers stay listed above the composer while they run, even after the project bot finishes replying.
- The browser toolbar can be restored from its top edge or from View → Show Browser Toolbar. Refreshing Tot clears the webpage from the conversation and keeps the tab available in the work area.

## 0.52.1 - 2026-11-22

Published as [`v0.52.1`](https://github.com/hapwi/tot/releases/tag/v0.52.1) from `f000268168a38fe5e8c50c7e8a32db5a83aca09d`. GitHub release `454711554` was marked Latest stable with twelve verified assets.

- Hover at the top edge of the desktop browser to reveal its toolbar. New tabs accept clicks, and closing the work area clears the webpage from the conversation.

## 0.52.0 - 2026-11-22

Published as [`v0.52.0`](https://github.com/hapwi/tot/releases/tag/v0.52.0) from `66d65f0d767f199f0c5d551bbd6450c7447785f6`. GitHub release `454691247` was marked Latest stable with twelve verified assets.

Tot adds built-in shadcn tools and makes it easier to follow work from project bots and the desktop browser.

- Tot and its project workers can browse and inspect the public shadcn/ui registry through built-in tools.
- Tot-managed workers use a private temp directory on the host data filesystem so package runners can keep working when the system temp mount hits its quota.
- Tot includes the official shadcn/ui skill. Ask for it directly, or use Tot for UI work in a project already configured with shadcn.
- Follow-ups to a project bot keep their own reply in the same project conversation. When a reply leaves work unfinished, Tot checks what remains against the original request.
- Project bots send implementation to worker threads and stay available for conversation. They check which workers are running and route related follow-ups to the worker already doing the work.
- Tot and project bots attach requested browser screenshots directly in chat as each view is ready.
- A hidden desktop browser toolbar leaves the full pane to the page. Hover at the top edge to use the tabs, address bar, and browser controls over the live page.
- Agent-controlled browser tabs show a readable Tot badge and stay in the tab strip when the work area is full.
- Fixed a repeating “Reconnecting to host” notice on iPhone when the host sends desktop terminal updates.

## 0.51.0 - 2026-11-22

Published as [`v0.51.0`](https://github.com/hapwi/tot/releases/tag/v0.51.0) from `17cd06215e47fb3f9b6aececdea2e46c6fb2a45f`. GitHub release `454338371` was marked Latest stable with twelve verified assets.

The desktop browser gains ad blocking and floating pages, and Tot keeps related project work with its existing worker.

- A linked PR can settle its finished worker automatically after merge. Project bots and the main Tot chat stay available.
- Tot sends related fixes back to the worker that already has the work. Worker briefs put the change first and carry your design references and the checks that matter.
- Workers in Tot chat and project bots follow the same UI and Hapmode guidance. They report which workflow they used and what they checked.
- Hide the entire desktop browser toolbar and tab strip. Hover at the top edge to reveal them, or pin the toolbar back into place.
- Desktop Browser blocks ads and trackers by default. Use the three-dot menu to allow them on a site.
- Sign in privately on the current page without reloading it. Saved Tot accounts can fill email-first sign-in forms and the password step that follows.
- The three-dot browser menu stays over the live page. The agent controls above the page no longer show a divider.
- Float a page inside the Tot window and switch tabs through its floating controls.

## 0.50.0 - 2026-11-22

Published as [`v0.50.0`](https://github.com/hapwi/tot/releases/tag/v0.50.0) from `ddaca061cfaeb1161b8b534ebda80624f8435acc`. GitHub release `454281357` was marked Latest stable with twelve verified assets.

- Reorder desktop browser tabs, hide the address toolbar, and go back or forward with trackpad gestures and mouse side buttons. Agent-controlled tabs are labeled Tot.
- Desktop updates preserve eligible browser sign-ins. Save and fill website passwords from a private sign-in tab.
- Agent terminals appear and update as Tot starts and stops them, with a clearer empty state.
- Portrait videos open in a bottom-right floating browser window for scrolling through short-form feeds.
- Float an entire browser page, follow links, and switch between open tabs from the floating window. Picture-in-picture opens the page when there is no playing video.
- Install and sign in to Tot’s Antigravity runtime from Providers settings.
- Browser workers reuse their open tab for related steps. They scroll with real wheel input, click visible controls, and see a fresh screenshot after interacting. The agent cursor follows the input and fades when idle.
- Background agent tabs have their own limit, so they leave room for you to open browser tabs.

## 0.49.2 - 2026-11-22

Published as [`v0.49.2`](https://github.com/hapwi/tot/releases/tag/v0.49.2) from `4f732902f84fd61ba4c5be2c442b37cd7e79ff9c`. GitHub release `454222288` was marked Latest stable with twelve verified assets.

- Asking for an interactive chart again tells Tot to publish it in the current reply.
- Tot checks that inline charts use the conversation background before showing them.

## 0.49.1 - 2026-11-22

Published as [`v0.49.1`](https://github.com/hapwi/tot/releases/tag/v0.49.1) from `8cda9ebed2836085cb48335a251dfd54da30a443`. GitHub release `454205218` was marked Latest stable with twelve verified assets.

- Interactive charts published by Tot appear in chat, including charts already saved in the conversation.
- New interactive charts follow the chat theme on desktop and iPhone, with the same chart palette in both.

## 0.49.0 - 2026-11-22

Published as [`v0.49.0`](https://github.com/hapwi/tot/releases/tag/v0.49.0) from `d3084c20579d28d06f70e6a7cc79c6acc303af2a`. GitHub release `454190801` was marked Latest stable with twelve verified assets.

Ask Tot for an interactive chart and explore it directly in the conversation.

- Charts and interactive reports appear inline in desktop and iPhone threads, even when a worker gathered the data. Open a visual full-screen for a closer look.
- The composer shows “Tot is working” during background research.
- Browser screenshots and other images Tot attaches appear directly in iPhone chat and open in the image viewer.

## 0.48.3 - 2026-11-21

Published as [`v0.48.3`](https://github.com/hapwi/tot/releases/tag/v0.48.3) from `ec566ae7d845a8120a5e35ed34a8a480aa72a647`. GitHub release `453791884` was marked Latest stable with twelve verified assets.

This update makes finished work easier to read on iPhone and helps Tot wait for the right usage reset.

- On iPhone, completed project work has a short request title and a summary visible in the thread. The card keeps Thread and Reply together and hides internal proof-log text.
- Tot reports a provider’s known reset time when a delegated run reaches its usage limit. Claude reset routines wait for an exhausted weekly allowance before running.
- Tot reuses relevant answers and sources from the thread, so follow-up questions skip checks that were already done.
- On iPhone, the Terminals count is shown from the moment the three-dot menu opens, so the menu stays the same size.

## 0.48.2 - 2026-11-21

Published as [`v0.48.2`](https://github.com/hapwi/tot/releases/tag/v0.48.2) from `6ca59ef8563157ffec6c01123897981f8eb09b23`. GitHub release `453763969` was marked Latest stable with twelve verified assets.

This update fixes checkout waits and improves how iPhone shows updates, dictation, and images.

- A closed task no longer blocks a checkout. Tot can start new work from a named PR branch even when the main checkout has local edits.
- iPhone Host Updates shows a simpler version and action, with a progress bar during download, installation, and reconnecting. Errors from earlier attempts clear when the host is already running the requested version.
- The iPhone dictation waveform fills the space between Cancel and Finish while Tot is working.
- Pinch or double-tap to zoom into images in the iPhone viewer, then drag to see another part of the image.

## 0.48.1 - 2026-11-21

Published as [`v0.48.1`](https://github.com/hapwi/tot/releases/tag/v0.48.1) from `e152775699205af3eeed92bfe15494f3cebc35ba`. GitHub release `453750825` was marked Latest stable with twelve verified assets.

- Browser screenshots published in chat load from Tot’s own capture folder after the host updates. iPhone displays them in wider previews.
- The iPhone model picker opens at full height with the active model at the top. Provider rows open their model lists, and search only returns models from connected providers. Reasoning and Service Tier show their current values and a menu indicator.
- Host Updates shows download progress and keeps the update visible while Tot restarts and reconnects.

## 0.48.0 - 2026-11-21

Published as [`v0.48.0`](https://github.com/hapwi/tot/releases/tag/v0.48.0) from `c9551674f09b072d2a7afabf55ccb6f4b63ee4b8`. GitHub release `453714450` was marked Latest stable with twelve verified assets.

This release improves the iPhone browser and adds a desktop browser screenshot menu.

- The iPhone browser keeps the page visible behind Liquid Glass and gives websites room for their bottom navigation. The toolbar shrinks to a compact address pill as you scroll. Scroll back up or tap the pill to expand it.
- The desktop browser’s camera button offers **Attach to composer** and **Copy image**.
- Attached projects and personas use slimmer, rounded chips in the iPhone composer.

## 0.47.0 - 2026-11-21

Published as [`v0.47.0`](https://github.com/hapwi/tot/releases/tag/v0.47.0) from `5a78d4226b5e2bdc75170d20b41c4abac2853d73`. GitHub release `453683827` was marked Latest stable with twelve verified assets.

This release improves pull request linking, worktree cleanup, and the iPhone browser and keyboard.

- Project bots and workers can attach one or more pull requests to a Tot thread through native tools without reconnecting an external T3 app.
- Project activity keeps delegated threads visible while their project bot integrates the result.
- Project bots offer a Yes or No worktree cleanup card in chat. Small changes can clean up automatically once they’re integrated and the worktree is safe to remove. Approving cleanup reuses the integration check.
- The iPhone browser has a wider bottom address field that stays readable on light and dark pages. It shows the site’s name until you tap to edit the full address.
- On iPhone, the keyboard follows the transcript drag, and the conversation pauses its bottom anchor while you scroll into history.

## 0.46.2 - 2026-11-21

Published as [`v0.46.2`](https://github.com/hapwi/tot/releases/tag/v0.46.2) from `a8d38fe05a4ea366d10c6e67af4dc439853fd769`. GitHub release `453655659` was marked Latest stable with twelve verified assets.

- Picture-in-Picture uses the same chat and composer styling as the main window.
- Project bots delegate implementation to worker threads and default to separate worktrees for independent changes. Their active workers appear in project activity even while the bot is idle.

## 0.46.1 - 2026-11-21

Published as [`v0.46.1`](https://github.com/hapwi/tot/releases/tag/v0.46.1) from `96398ca1952188529761c773032a6dce996163ca`. GitHub release `453639523` was marked Latest stable with twelve verified assets.

- Attached projects and personas stand out more clearly in the composer. Project bots use their project favicon in chat and activity, with a folder icon when no favicon is available.
- On iPhone, scroll the conversation to dismiss the keyboard. Scrolling within a long draft keeps the keyboard open and preserves your text.
- Messages with browser annotations reach project bots and personas. You can retry a saved message that previously failed to send.

## 0.46.0 - 2026-11-21

Published as [`v0.46.0`](https://github.com/hapwi/tot/releases/tag/v0.46.0) from `70fa6ba7378bca6857d1485828853658c4410b62`. GitHub release `453615786` was marked Latest stable with twelve verified assets.

- Local projects have a persistent project bot. Use `/` to talk to it directly, attach personas, and see the bot’s results in chat as it coordinates its own worker threads. Project bots follow Tot’s model by default, with an override in Providers settings.
- Project bots manage terminals and keep one checkout serving the live preview as independent workers use separate worktrees.
- Project bots ask before immediate worktree cleanup. Idle cleanup preserves pinned, dirty, unmerged, and in-use checkouts.

## 0.45.0 - 2026-11-21

Published as [`v0.45.0`](https://github.com/hapwi/tot/releases/tag/v0.45.0) from `9238c106ad77fa0ef9d21631d422635d86296096`. GitHub release `453591095` was marked Latest stable with twelve verified assets.

- Tot can continue the original worker when its result was reported but the user’s request is still pending.
- Tot and its agents can request private browser sign-in details in chat for supported forms.
- The `/` picker and selected project chips show project favicons when available.

## 0.44.0 - 2026-11-21

Published as [`v0.44.0`](https://github.com/hapwi/tot/releases/tag/v0.44.0) from `4ca860534351ecf08bc5182f434d8144b36fb38c`. GitHub release `453441554` was marked Latest stable with twelve verified assets.

- Use `/` to select a project and add multiple personas in chat. Attached personas can work in the selected project. Use `@` to attach apps and plugins.
- Worker threads show live activity near the title and expand their latest activity group while the run is active.
- Tot settles idle project threads when their requests are fully addressed. Later work opens a fresh thread.
- When a worker frees a checkout, Tot can start the queued request under its original ownership even after the earlier request is complete.
- Project subagents can use their parent assignment’s browser computer in their own tabs.
- Tot and workers can resize their browser tabs using the same dimensions as the desktop controls.
- Browser tools guide agents through visible controls and full-size image viewers, and report when a requested image capture is missing.
- Browser actions avoid repeated configuration lookups and tab writes. Reused desktop tabs are ready for inspection as soon as the page DOM loads.

## 0.43.2 - 2026-11-21

Published as [`v0.43.2`](https://github.com/hapwi/tot/releases/tag/v0.43.2) from `2c08af7b789a7bf60764c217828d1f385909b205`. GitHub release `453415891` was marked Latest stable with twelve verified assets.

- Tot can read, close or restart a worker’s managed terminal using its terminal ID alone.
- The picture-in-picture composer has a clearer surface and more room in short windows.

## 0.43.1 - 2026-11-21

Published as [`v0.43.1`](https://github.com/hapwi/tot/releases/tag/v0.43.1) from `f5e2051243457219f56e2c8deb595d4ebe48595a`. GitHub release `453405245` was marked Latest stable with twelve verified assets.

- New requests keep their tools when Tot queues a background check on older work. Project launches can proceed during the new request, and the background check runs afterward.

## 0.43.0 - 2026-11-21

Published as [`v0.43.0`](https://github.com/hapwi/tot/releases/tag/v0.43.0) from `d383110149b26b587cd0174a084bf8340e37d241`. GitHub release `453334893` was marked Latest stable with twelve verified assets.

Project threads now carry Tot’s work from the first request through the result.

- The Tasks menu, cards and detail screens are removed across desktop, web and iPhone. Use Threads to follow work. Older task links open the original project threads when their owners are known. Routines stay in Settings.
- Result cards, activity, catch-up, iPhone notifications and Live Activities open the thread that produced them. The companion orb reflects running threads and pending questions or approvals.
- Follow-ups reach the thread that owns the request, even after a restart or a provider change. Tot can continue a private helper on a later request while retaining the earlier run’s context.
- Project workers, private helpers and personas use the browser of the computer that sent the request, with its existing sign-ins. Each thread controls its own tabs and respects the request’s stop and approval settings.
- Personas can use a chosen provider, model and authorized project.
- Tot uses requests and threads to track ordered work, manage holds and bind results and pull requests to the work that produced them. Repeated checks of unchanged requests are skipped.
- The iPhone header draws the live Tot orb even if its embedded renderer reports itself hidden during startup.


## 0.42.2 - 2026-11-20

Published as [`v0.42.2`](https://github.com/hapwi/tot/releases/tag/v0.42.2) from `a68c167c9acf18218ce64e166a4b52ad82b1bb08`. GitHub release `452743804` was marked Latest stable with twelve verified assets.

- Background task reviews see their assigned requests and can finish reconciling a delivered task using its original user request. An update during completion verification resumes that check after restart.
- Tot can start a managed dev server directly in the preview checkout while other workers use separate worktrees. Unrelated worker activity no longer invalidates a checkout check.
- An explicit provider switch can continue a usage-limited task in a fresh thread once its previous writer is idle. Tot keeps the original step order when the user changes models.

## 0.42.1 - 2026-11-20

Published as [`v0.42.1`](https://github.com/hapwi/tot/releases/tag/v0.42.1) from `30c48472c3288dccbf6bcfd8486f381350d82cb9`. GitHub release `452696863` was marked Latest stable with twelve verified assets.

- Tot can mark a blocked follow-up done when the conversation shows the requested result was delivered. Completed worker tasks and their matching merged pull requests can move to Done automatically. Requested checks and releases still have to finish.

## 0.42.0 - 2026-11-20

Published as [`v0.42.0`](https://github.com/hapwi/tot/releases/tag/v0.42.0) from `9e18ff76db1012e06a9abd6dc83a123ce722865b`. GitHub release `452638548` was marked Latest stable with twelve verified assets.

- Browser steps in the same task reuse its tab on the same site. Tot, personas and workers can open separate tabs for parallel checks. Background threads without a requesting device can use the host browser.
- Follow-up messages promoted into a new turn keep their request tracking. Worker selection recognizes requests to continue with Opus, Sonnet or Haiku.
- Tot keeps access to the browser tab it opened when the same conversation turn switches task focus.
- Queued workers inherit the original request’s desktop browser and can open their own background tab for signed-in preview checks.
- Typing in desktop chat or mini chat keeps its keyboard focus while an agent opens or navigates a browser tab.
- Tot can restart managed dev servers in their existing checkouts and run interactive shell aliases. Worker and persona prompts are shorter for routine requests.
- Working tasks appear first. Blocked requests show their recorded reason, and a rejected send to a historical worker no longer turns a direct browser action into unfinished work. Verified closure also settles previously blocked requests.
- Tot is the default light and dark theme on desktop, web and iPhone, with neutral surfaces and blue controls.

## 0.41.0 - 2026-11-20

Published as [`v0.41.0`](https://github.com/hapwi/tot/releases/tag/v0.41.0) from `5bfaa78ccd1b38ea5b2c24f0246a4eccaa2e3fee`. GitHub release `452576959` was marked Latest stable with twelve verified assets.

- Tot starts ready tasks when a worker finishes, even after a host restart. Queued work remembers the provider and checkout you chose. Removing a task clears its queued launch.
- Independent workers can use different providers and work from the same local preview commit in separate worktrees. Tasks that need a busy checkout wait for its writer to finish.
- Workers keep their existing browser tabs when you send a follow-up or the host restarts.
- Mini chat keeps its pickers inside the panel. Hovering over the work area’s expand and sidebar controls keeps the chat and browser preview in place.
- The desktop terminal button shows how many host terminals are running. The companion iPhone build shows the count in More and identifies older hosts that need an update to share terminals.
- Fixed an error that could appear when the desktop app closed during an update.

## 0.40.0 - 2026-11-20

Published as [`v0.40.0`](https://github.com/hapwi/tot/releases/tag/v0.40.0) from `3f0f12c79050b3407792d33fa9927067dd3136b0`. GitHub release `452516474` was marked Latest stable with twelve verified assets.

- Tot checks delivered worker results against the task and continues unfinished work. Ready requests beyond the first batch keep their place for an automatic follow-up.

- Completed routines appear after their findings, including delegated replies. Chat clears abandoned partial answers when a steered Codex turn delivers its final reply.

- Project workers get reporting and proof tools from their own signed session after host restarts and updates. Previously prepared briefs pick up the current reporting tools at dispatch. Workers can open independent host browser tabs while the requesting desktop is offline, and Tot and workers can see which threads hold tabs.

- Updated the desktop to Electron 45 and refreshed the web UI, push notification and build dependencies.

- Tot, personas and project workers can run dev servers in managed terminals. View and stop sessions in the desktop Terminals popover or the iPhone chat menu.

- Provider limits opens at full sheet height from the iPhone chat menu.

## 0.39.0 - 2026-11-20

Published as [`v0.39.0`](https://github.com/hapwi/tot/releases/tag/v0.39.0) from `6453a4a1694f639897f0f58293d23cb34dbd1877`. GitHub release `452457016` was marked Latest stable with twelve verified assets.

- Closing an agent browser removes its tab from the work area, even if the page closes itself. Agents can open a fresh background tab to continue requested work.

- Closing a browser tab no longer disconnects other tabs when a final debugger event arrives late.
- “Open my own tab” opens the agent’s current address in a separate user tab. The tab strip marks pages under agent control.

- Click a task row in the Tasks popover to add it to the chat draft. Its side-panel button opens the task in the work area.

- Tot, workers and personas can identify their browser tabs across turns and close the exact tab you request, including a tab in use. You can also close a tab while Tot controls it.
- Removed the divider beneath the browser address bar.

## 0.38.0 - 2026-11-20

Published as [`v0.38.0`](https://github.com/hapwi/tot/releases/tag/v0.38.0) from `50bc812fb723e102818223dc9637c04b01015c10`. GitHub release `452419158` was marked Latest stable with twelve verified assets.

- Tot snoozes usage-limited project threads until the provider’s reset and resumes the same work automatically. A manual hold keeps the work paused.

- Agent browser tabs and the links they open stay in the background by default, preserving the selected tab and keyboard focus.

- Read-only project reviews can run beside a writer in the same checkout with edits subject to approval.

- Tot opens separate background browser tabs. Take over a tab to drive or close it, hand it back to Tot, or open your own tab alongside it.

- The desktop browser reconnects to the same computer after a stalled connection, including after sleep or a network change.

- Opening a project activity card shows its thread list inside mini chat without resizing the desktop browser.

- Desktop mini chat stays open alongside browser menus and keeps the send controls visible while scrolling the conversation.

- Browser annotations send the typed comment and selected page context with the screenshot. Desktop chat also shows comments saved with earlier annotations.

## 0.37.1 - 2026-11-20

Published as [`v0.37.1`](https://github.com/hapwi/tot/releases/tag/v0.37.1) from `4236a327c9d0e64260e91bd1b096c6b79cc368ee`. GitHub release `452361380` was marked Latest stable with twelve verified assets.

- Discuss, file references, and other chat actions use the open desktop mini chat and preserve the current work tab and draft.

- Project workers can resume in the verified redesign worktree when Tot supplies the path and branch as separate launch arguments.

## 0.37.0 - 2026-11-20

Published as [`v0.37.0`](https://github.com/hapwi/tot/releases/tag/v0.37.0) from `934d5f46dca647a1e8edbf279c081d83c65de53c`. GitHub release `452346936` was marked Latest stable with twelve verified assets.

- Tot can hand off unfinished local changes to a new project worker in the same worktree. It verifies the checkout and branch and checks for an active writer before dispatch.

- Project work can appear on the iPhone Lock Screen and Dynamic Island with its project icon, elapsed time and requests for input. The host keeps the activity updated while the phone is locked. Tap to open the project.

- Tapping an iPhone notification opens Tot safely and routes to the alert after the app becomes active.

- iPhone result cards show the same brand logos as desktop, including Vercel, in light and dark mode.
- Projects in iPhone Settings opens with saved repository folders while the list and custom icons refresh.

## 0.36.2 - 2026-11-20

Published as [`v0.36.2`](https://github.com/hapwi/tot/releases/tag/v0.36.2) from `1d8663dd25d11ac28746411e35d25c0f3e08837b`. GitHub release `452309307` was marked Latest stable with twelve verified assets.

- Opening or expanding desktop mini chat brings the newest message into view, including over a browser tab.

- Desktop update controls respond immediately to Download and Install, show progress through restart, and spend less time preparing the download.

## 0.36.1 - 2026-11-20

Published as [`v0.36.1`](https://github.com/hapwi/tot/releases/tag/v0.36.1) from `3330b36fec627d887453dee290b3beb80d5eb28b`. GitHub release `452292945` was marked Latest stable with twelve verified assets.

- The desktop Work area tab bar sits flush with the page below.

- Manually scrolling back to the newest iPhone message keeps its native momentum as the jump button disappears.

## 0.36.0 - 2026-11-20

Published as [`v0.36.0`](https://github.com/hapwi/tot/releases/tag/v0.36.0) from `b8be5a9fdd0484ee6d91827d0ea71bee471079f9`. GitHub release `452282646` was marked Latest stable with twelve verified assets.

- On iPhone, the “Reconnecting to host” pill gently expands and fades when the connection returns. Reduce Motion makes the change immediate.

- Ask Tot to remove a project from its project list, even if its folder is already gone. As in Settings, removing the registration also removes its Tot threads.

- Tot catches up on production deployments for registered GitHub projects when the host comes back online. Successful deployments appear in chat, and failed deployments include the commit and available log details.

## 0.35.0 - 2026-11-20

Published as [`v0.35.0`](https://github.com/hapwi/tot/releases/tag/v0.35.0) from `5242a04e064acd3aa41ab2659b2b9fe4f22a4b75`. GitHub release `452238525` was marked Latest stable with twelve verified assets.

- Desktop Tot reloads the chat in the same window if its renderer exits while the host is healthy.

- Grok shows the weekly or monthly allowance after a reset when billing supplies the complete period and omits the zero usage percentage.

- Workers can correct a truncated handoff credential and retry the report with the host’s specific error.

- Webhook routines queue up to 20 waiting deliveries in arrival order. Retries return the same run and its current status. Full queues and daily limits tell senders when to try again.
- An optional self-hosted relay keeps events while the Tot host is offline and resumes delivery when it returns.

- On iPhone, finished-work cards separate project, status, task title and result. Thread, reply and disclosure actions use labeled controls, and a long press offers the system share sheet.
- Settings switches use the native iOS track and thumb. Notification category changes respond immediately while their host save is pending.

## 0.34.0 - 2026-11-20

Published as [`v0.34.0`](https://github.com/hapwi/tot/releases/tag/v0.34.0) from `52244f1a46ba55aeaf938a6cbc4840fe8754ccb9`. GitHub release `452223373` was marked Latest stable with twelve verified assets.

- The desktop model picker remembers Favorites or the last provider for each host. The right pane identifies the selected model and groups its settings in compact rows.
- iPhone chat renders a short acknowledgment in smaller, secondary text when the answer follows, matching desktop.

- Desktop and iPhone open saved worker history while the live thread catches up.
- Project workers record their reasoning effort when available, and Tot and the worker previews show the setting for the run.

- iPhone notifications name routine runs and project work. Choose alerts for replies, projects, routines, and requests for input separately.
- Newly accepted webhook and project events wake their routine immediately. Duplicate deliveries share the original run.

- Project workers use the saved workspace project-work model when a launch omits an override. Tot checks that model against the worker’s catalog before launch.

- On iPhone, Tot’s chat avatar follows the toolbar marble’s activity colors and motion setting. Projects without artwork show a full folder outline in the activity bar, task cards and Settings.
- Working cards above the iPhone composer ease in and pop out as their neighbors slide into place. Reduce Motion keeps the changes immediate.

- A sent iPhone message appears at its final size and slides into place. The Send button keeps its solid circle as it switches back to dictation.

- The iPhone composer’s attachment button has a smaller, higher-contrast plus in both layouts.

- On iPhone, a sent message and its timestamp settle together above the composer, including when a multiline draft clears. Reduce Motion places the message immediately.

- Returning to a paired iPhone chat on cellular lets you send once the host verifies the conversation, while history continues loading. Network changes keep in-progress downloads and wake a stalled connection.

- When iPhone chat retries a conversation refresh, it shows a single “Reconnecting to host” notice.

- In the compact iPhone composer, “Ask Tot anything” and the caret sit closer to the attachment button.

- On iPhone, swiping down to dismiss the keyboard starts at the composer. The empty composer changes shape with the keyboard. Its text and buttons settle into place before the glass finishes moving, and a draft stays at its editing width. The chat keeps following the latest reply until you scroll away.

- The iPhone composer switches between compact and expanded layouts without repeatedly rewrapping the draft during the keyboard transition.

- On iPhone, the dictation waveform beside Send lines up with the stop square. Starting voice turns the plus into Cancel along with the waveform, with the keyboard open or closed.
- Scrolling the iPhone conversation back to the newest message by hand hides the down arrow. Small movements near the bottom keep it hidden.
- The iPhone transcript lays out recent history on opening and scrolls behind the composer without cutting rows off early.
- The iPhone browser keeps site content clear of the Dynamic Island, home indicator and bottom toolbar. The address bar collapses, and the status area follows the site’s theme.

- On iPhone, the latest reply moves with the composer as the keyboard opens and closes. Earlier messages stay in place when you are reading history.
- The iPhone send circle stays in its trailing slot as the stop control appears.

- Your iPhone message bubbles use the same body text size and line spacing as Tot’s replies.

- The iPhone down arrow stops a history scroll and returns to the latest message as earlier rows finish loading.

- On iPhone, messages sent directly to a persona show its icon and name above the bubble. Activity pills share the height of “Tot is working.”
- The iPhone persona timer appears with its working card.

- iPhone chat preserves your reading position when an earlier reply or card changes height above the viewport.

- iPhone chat does less layout work while scrolling through earlier messages.

- On iPhone, the reconnecting notice sits above the composer and the saved chat stays in place. Tot keeps retrying the saved host while the app is open and retries right away when the network changes or you return to the app.

- On iPhone, finishing dictation places the cursor after the new text. Use the waveform next to Send to add more speech to the same draft.

- Earlier iPhone chat pages now load report and image-status cards alongside messages. Tap a routine in a chat report to open its schedule, run history, and controls. Persona setup replies show their status and let you answer a pending question or use the saved persona.
- Provider-limit reports, routine lists, and image-generation status now appear inline in iPhone chat. Reports show what Tot captured when you asked, with a button to open live limits or manage routines.
- Active personas now appear above the iPhone composer with their avatar, work status, and time in progress. Tap a card to see their conversations and workers. Project worker cards now appear as workers start and show when approval is needed.
- Typing `/` in the iPhone composer now shows matching commands and saved personas. Choosing a persona attaches a removable chip with their name and avatar, and sends the message to them.

- iPhone now shows Tot's result cards the way desktop does. A reply with sourced results, such as Fantasy Manager's injury update, shows a native card between its paragraphs instead of a block of raw JSON. This applies to new and saved replies, to persona and worker results and to project threads. iPhone supports the same card types as desktop: scores, events and agendas, facts, tables, weather, flights, deliveries, email, quotes and work status. A card that is still streaming or has invalid data stays hidden, as on desktop. Other code blocks, links and the reply order don't change.
- iPhone task cards in the chat now match desktop. The project name appears before the title, an empty project no longer leaves a stray "· Done", and the status reads as on desktop, for example "Ready for review" with "Not shipped". What changed is folded behind the title as plain text without Markdown symbols, so the card doesn't repeat the reply above it.

- iPhone replies now show who is speaking, as in a group chat. A persona's reply group starts with its saved picture or icon and its name, for example Fantasy Manager, instead of a plain "Response from" line. Tot's replies start with its marble and display name. The name appears only when the speaker changes, and copy, reply and VoiceOver work as before.
- iPhone shows a compact pill for delegated work, such as research Tot started, while it is still running after Tot's reply has finished. The pill comes from the conversation's own record of that work and goes away when the work ends. Work already shown as a project pill is not shown twice, and the chat doesn't move.
- On iPhone, a reopened or reconnected chat shows the saved conversation right away while it reconnects. If the saved copy couldn't be read because the phone was still locked at launch, the app reads it again when you open it. If the copy is too large, older messages are dropped so the rest can still be saved. A loading line stays visible until the host sends history, and the empty welcome appears only for a chat that is actually empty. When history arrives, the chat opens at the latest message instead of a blank screen, and saved earlier messages stay in place.
- In the compact iPhone composer, the working and activity pills now line up slightly inside the composer's left edge, as they do when the composer is expanded.

- On iPhone, messages sent from desktop show your words and attached tasks. Internal persona details stay out of the bubble, copied text and reply preview.

- The centered iPhone chat orb is slightly larger and sits farther below the Dynamic Island.

- On iPhone, the working, activity and request cards above the composer now close in place when they go away. Each card shrinks slightly and closes onto its own center line instead of sliding down and fading out. Cards stay where they are while they close, including the last card, and any card above moves down only after it is gone. A collapsing question closes the same way while its "Input needed" bar appears. Arrival, the reserved space, the composer and the chat position are unchanged, and Reduce Motion still removes cards at once.
- iPhone chat now keeps a quick follow-up below the message it follows. If you send a follow-up before Tot starts replying to your first message, the reply appears below the follow-up, as on desktop and T3. Before, the reply could move up under your first message when it arrived or when the host confirmed the follow-up. A reply that was already showing before you sent stays above your follow-up. The order also holds after you reopen the app, reconnect, or scroll past the live part of the chat. Older history that this iPhone never saw live, and chats saved by earlier builds, still use message times until the host shows them live again.
- The iPhone composer now rises with the keyboard when you tap it, instead of jumping to its final position before the keyboard appears. It also follows the keyboard down when it closes, and still follows your finger when you drag the keyboard away, change direction or let it spring back.
- The iPhone chat header centers a slightly larger Tot orb on the screen. Tasks, Provider limits and Settings now open from one More button at the top right as a native menu anchored to the button, and opening it puts the keyboard away. Each choice opens the same view as before. The More button sits on one round glass circle centered on smaller dots, instead of a wide oval.
- iPhone jump-to-latest now works while the chat is still coasting after a swipe. One tap stops the scroll and carries you down to the latest message, and the button hides when you arrive. Before, the leftover scroll fought the jump and the chat could stall or bounce. Dragging again still takes over, and Reduce Motion jumps without animating.
- iPhone provider limits show one small "Checked" time under the title instead of repeating it on every provider. A provider that only has last known limits keeps its own date beside current ones.
- iPhone questions and approvals now dock above the composer instead of scrolling away in the chat. The card fits above the keyboard and scrolls inside itself. Tap its header to collapse it into an "Input needed" bar. Your chosen options, typed answers and chat draft are kept. When several requests wait, page through them. Questions from project workers are answered through their own host request and can open their thread. Read-only pairings, unverified sessions and changed questions still block sending.
- iPhone chat reserves room above the composer for one compact status card. The working pill can appear on Send and disappear when the reply finishes while the conversation stays in place. Expanded questions open over the thread and collapse back into the same space.
- A sent iPhone message now appears in the first frame after you tap Send, with a short rise and no fade-in. Persona routing and message formatting are prepared before the first send, and delivery status no longer redraws every visible bubble.
- iPhone dictation now keeps Cancel, the waveform and Finish on one centerline in the compact and expanded composer. The waveform grows in place from its centerline when you start and settles back when you cancel or finish, without moving the composer, the keyboard or a scrolling thread. The plus menu opens from the plus button and leaves the composer visible. An empty or short draft no longer scrolls or bounces inside the editor. Scrolling inside the editor starts only when the text is taller than the editor.

- iPhone chat follows the bottom of the thread when you tap Send so the new message stays above the composer as the draft clears, with the keyboard still open. A newly sent bubble rises briefly from the composer side, or fades in with Reduce Motion. It keeps its text while the host confirms it and shows the working card when the host reports an active turn. A follow-up queued while the first turn is starting can steer that turn once it is running.
- Dictation turns the composer’s existing plus and waveform buttons into Cancel and Finish. The compact and expanded composer each keep their resting height while recording. With the keyboard open, the waveform opens from the voice button and the live sound samples travel across the glass. Cancel and Finish stay in the toolbar positions. Finish shows transcription progress inside the same button and reveals the words as the editor resizes. Cancel keeps the current draft. Typing the first character after Return keeps the new line at its measured height. Message timestamps and the copy and reply icons use smaller, secondary styling.

- iPhone history reuses formatted user messages, groups activity in one pass and measures prose before display. The compact composer expands with focus and stays above the keyboard during interactive dismissal. The plus button opens an anchored attachment menu over the compact or focused composer, and images can be pasted directly into the editor. Dictation morphs the composer into a glass waveform with cancel and finish controls, hides the caret and returns the transcript to the draft.
- Tasks opens taller so the empty state clears search. Workers shows current workers, and worker details open in the same navigation stack. Settings supports swipe dismissal, gives switches a distinct on track and combines appearance and themes. Mode, palettes and orb motion update immediately and are saved only on this iPhone.

- iPhone supports on-device voice dictation from the empty composer. The waveform responds to microphone volume while you speak. Tap the checkmark to review the text. Silent recordings leave the draft empty.
- iPhone Settings opens as a full-height sheet. Chat and worker threads animate the return to the latest message, and reconnecting shows a compact status.
- iPhone controls use a neutral tint in both appearances. The larger chat orb and the Settings orb share their activity state. Workers show Tot-owned threads with centered provider marks, and Active tasks follow desktop rules for running work and items needing attention.
- iPhone chat scrolls to a newly sent bubble and floats the glass composer above scrolling messages and the docked keyboard. Settings add and refresh controls render their symbols with their glass background during navigation.

- iPhone chat inserts outgoing messages on tap and processes live history updates off the UI thread. Host-backed Settings pages reuse session data while refreshing.

- iPhone Settings uses native forms, lists and navigation for host configuration. Sections open on the current theme without starting a web page.

- On iPhone, a follow-up accepted while the provider starts can steer the same response as soon as it is ready. Settings opens host-backed pages directly.

- iPhone Settings loads a smaller host snapshot when opening projects, providers and other host-backed pages. Project icons and persona pictures can load through the native bridge.
- iPhone chat reads messages, replies and run status from the same live conversation as desktop. The working card shows Tot’s orb, and tapping the header orb leaves the conversation in place.

- On full-control iPhone pairings, Tot sends main-chat text over the host’s native conversation socket. You can steer a running response while an earlier message is awaiting acknowledgement. The send button uses a neutral foreground color in light and dark mode.

- On iPhone, provider limits open with the last available allowances and refresh in place. The model picker supports search, and provider logos appear in chat, the model picker and limits.
- The iPhone app switcher shows the current screen. Chat has neutral toolbar icons, a simpler composer without saved prompts, and continuous feedback while a sent message reaches its run. Settings search, empty lists and retry actions also received updates.

- On iPhone, the limits chart can read from Tot 0.30.0 hosts. Expired chat attachments are recovered when the host still has the file. Interrupted sends stay with their message and leave the composer free. The chat header shows the orb without a clipped nickname.

- iPhone Projects shows repository names and paths in compact, wrapping rows. T3 import settings expand on demand.

- Answer questions and review approvals in the conversation that requested them. The desktop chart icon in the chat toolbar opens provider limits, remaining allowance and reset times.
- Tasks and composer tools open in resizable iPhone sheets. Projects and other settings use standard back navigation. Tot’s orb uses desktop’s animated renderer and respects Reduce Motion.

- Tot for iPhone opens directly into the conversation, with a Liquid Glass composer, host themes, and one-tap access to Tasks. Follow worker threads, review results, open published presentations and see what needs a decision.
- Manage projects, personas, routines, providers and connected apps from iPhone using the same controls as desktop. The redesigned app also brings over usage limits, persona addressing and shared saved drafts with files and task references.

- Native iPhone styling uses Inter, neutral surfaces and consistent container corners. iPhone remains on its separate development-build schedule.

## 0.33.4 - 2026-11-20

Published as [`v0.33.4`](https://github.com/hapwi/tot/releases/tag/v0.33.4) from `d6a76ea1f07ec2ab2b7c06241c8a183fe8026e9f`. GitHub release `452086465` was marked Latest stable with twelve verified assets.

- When search cannot retrieve the requested information, Tot’s main chat now directs the assistant to check the source in its browser during the same turn.

## 0.33.3 - 2026-11-19

Published as [`v0.33.3`](https://github.com/hapwi/tot/releases/tag/v0.33.3) from `2e696dc04d7713eee072488def0a6f84ced0fd66`. GitHub release `452062894` was marked Latest stable with twelve verified assets.

Tot refreshes provider allowances after a reset and sends new chat messages to your paired iPhone sooner.

- Checking provider limits in chat now refreshes expired readings. After a reset, the limits card shows which allowance is awaiting confirmation and keeps the other reported windows visible.
- New user messages from the host stream directly to connected iPhones as they are saved.
- Desktop and iPhone score cards can show the league’s Sleeper team avatars on existing fantasy matchups.

## 0.33.2 - 2026-11-19

Published as [`v0.33.2`](https://github.com/hapwi/tot/releases/tag/v0.33.2) from `8d77fcb1e20079f93c880f1d7162c3d82756dccc`. GitHub release `452005692` was marked Latest stable with twelve verified assets.

- Tot asks what to call you during introductions and carries your saved name across sessions. Other personal details you share, such as your address, are retrieved from host memory when relevant.

- Messages sent to long, compacted conversations reach other devices sooner.
- The host opens registered persona conversations in the iPhone read-only preview.
- Personas use Tot’s browser when search leaves a required fact unchecked, including during scheduled runs.
- On desktop the persona timer appears with its working card, and the Tab hint sits next to the suggested reply.

## 0.33.1 - 2026-11-19

Published as [`v0.33.1`](https://github.com/hapwi/tot/releases/tag/v0.33.1) from `0cab0ef2a6d74bdd943ff5ac2ffd58db1c41ba4e`. GitHub release `451966708` was marked Latest stable with twelve verified assets.

- Desktop theme changes apply text, buttons and backgrounds together immediately.
- Tot can correct a missing user quote when saving specialist profiles or changing a custom style.

- Appearance offers Tot Bot, T3 Code and T3 Chat. T3 Chat uses clearer text and controls in light and dark mode, and outlined buttons stand out from their cards.

- Desktop shows a small Tab hint when the composer offers a suggested reply.
- Tot can recover from a persona handoff rejected for missing or mismatched user evidence. The tool explains how to correct the call using the current message.
- Chat result cards on desktop and iPhone now show full values. On narrow screens, each value wraps below its label. Wider cards line up labels and values in columns.

## 0.33.0 - 2026-11-19

Published as [`v0.33.0`](https://github.com/hapwi/tot/releases/tag/v0.33.0) from `1a7c2e84c7243b51a94fc5cf238586f2ec4438f9`. GitHub release `451890592` was marked Latest stable with twelve verified assets.

Ask Tot what changed or shipped and get an answer based on current project evidence.

- Tot checks the registered project's checkout, remote branch, and recent pull requests before answering project-status questions. When asked what shipped, it also checks GitHub's production deployment and release records.

## 0.32.0 - 2026-11-19

Published as [`v0.32.0`](https://github.com/hapwi/tot/releases/tag/v0.32.0) from `a460427bcc261170032676fd3470d3d894b52529`. GitHub release `451803905` was marked Latest stable with twelve verified assets.

Follow routine runs in chat and use your paired host’s browser from iPhone.

- On desktop and iPhone, a routine card shows when a run starts, how it ends, and its findings directly underneath. Each routine keeps its own findings when several run at once.
- Ask Tot on iPhone to check a page in the paired host’s browser. Results come back in the same chat. If the host’s registered browser is offline, Tot identifies it so you know which computer needs attention.
- Delegated research keeps its activity status up to date when it finishes after Tot’s reply. Older stopped requests no longer trigger extra checks, and accepting a result clears its pending review.

## 0.31.0 - 2026-11-19

Published as [`v0.31.0`](https://github.com/hapwi/tot/releases/tag/v0.31.0) from `4f62d106d34229bf56fab29c2e352861e4a85e3a`. GitHub release `451260026` was marked Latest stable with twelve verified assets.

Tot can check your projects directly, and a paired iPhone can answer questions from the main chat.

- Ask what happened most recently in a project. Tot looks up connected projects by name in its registry before searching elsewhere, reads their threads for updates, and checks browser access when you ask to see a page. Its Codex chat filters out the duplicate T3 connector when it identifies one, so an expired connector login no longer interrupts that lookup.
- Answer a main-chat question from a paired iPhone. The host delivers the answer to the request that asked for it and flags questions that changed while you were answering.
- Files saved with chat drafts on iPhone can be retrieved from the host when they are still available.
- On desktop, when you send a follow-up while Tot is writing, the text you already saw stays above your message. Tot’s next reply appears below it, including after you reopen the chat.

## 0.30.0 - 2026-11-18

Published as [`v0.30.0`](https://github.com/hapwi/tot/releases/tag/v0.30.0) from `b3389684cede7b631d80ade598805fcb83b15c2d`. GitHub release `449937645` was marked Latest stable with twelve verified assets.

Float videos while you work, with steadier browser search and mini-chat attachments.

- Choose **Video picture-in-picture** from the desktop browser’s More menu. A playing video and its audio stay with you when you hide the work area.
- Fixed a blank-tab error that could block the address bar and new-tab search. **Retry browser view** reopens the tab’s view in place.
- The new-tab search field shows one rounded outline when you click or tab into it.
- Minimized mini chat shows the first attachment above the editor. Open the draft menu for additional files and references.
- The Work area launcher groups Project and Browser in a compact panel with clearer descriptions and keyboard shortcuts.

## 0.29.0 - 2026-11-18

Published as [`v0.29.0`](https://github.com/hapwi/tot/releases/tag/v0.29.0) from `e8836fe87221ec391f7039c584cf1a523611d736`. GitHub release `449886670` was marked Latest stable with twelve verified assets.

- The browser start page has a centered search field, Tot’s animated purple orb, and up to three recent pages. Favorites show each site’s favicon above your chosen name. Use the address-bar star to save, rename, or remove a favorite.
- Fullscreen mini chat prepares its conversation while the browser page is open, so the thread is ready to show. The minimize control matches the close icon at rest.
- Browser annotation keeps mini chat in place. In compact mini chat, open attachments and references from the composer toolbar.
- Tot, workers, and personas can identify and work with the selected tab you opened in Tot Desktop. A browser that connects just after a message can still be associated with the originating window.

## 0.28.1 - 2026-11-18

Published as [`v0.28.1`](https://github.com/hapwi/tot/releases/tag/v0.28.1) from `8f3b4ddb7e6ce2ab25baf64f181f51016696a126`. GitHub release `449780121` was marked Latest stable with twelve verified assets.

- In a fullscreen work area, press ⌘M on Mac or Ctrl+M on Windows and Linux to show or hide mini chat. In compact mode the header orb shows activity and the composer stays clear of cards. Expand the thread to see questions, activity, and notices.

- Browser pages follow the rounded work-area corners. Minimizing the floating chat folds the thread down toward the composer, and expanding it opens the thread upward from the same spot.

## 0.28.0 - 2026-11-18

Published as [`v0.28.0`](https://github.com/hapwi/tot/releases/tag/v0.28.0) from `5744d78228a24a3ca9d963bf8af3b5e361fa7833`. GitHub release `449744727` was marked Latest stable with twelve verified assets.

Keep Tot nearby in a floating chat while working fullscreen, and manage projects and routines directly from Settings.

- Fullscreen work areas open a movable mini chat with Tot’s live conversation and activity orb. Drag its header to place it, use minus or plus to fold or expand the thread, and toggle it with ⌘⇧M on Mac or Ctrl+Shift+M on Windows and Linux. Tot remembers its position on this device.
- Browser pages fill the work area and show loading progress in the address bar. ⌘T or Ctrl+T opens another browser tab in Tot Desktop.
- Chat attachment cards have aligned previews and actions. Clicking the composer keeps the typing surface clear, and visible inline marbles animate with Tot’s state.
- Projects Settings lets you clean retained storage for one project or delete the project and its Tot threads after confirmation. Its repository folder stays on disk. Linked hosts and work routing are under Host & devices.
- Edit schedules directly in Routines Settings. Persona descriptions wrap, long instructions keep Save within reach, and the Settings sidebar shows a centered version number.

## 0.27.0 - 2026-11-18

Published as [`v0.27.0`](https://github.com/hapwi/tot/releases/tag/v0.27.0) from `afb6b4341c177d123a38f674c51ce4b5f2d1c941`. GitHub release `449661652` was marked Latest stable with twelve verified assets.

- One glass marble shows activity across Tot, personas and workers. It turns blue while work runs, amber when a thread needs your input, jade when work finishes and violet at idle.
- Appearance includes Tot Bot and six T3 themes. Choose light and dark palettes independently. Motion lives in Appearance, and the assistant name lives in General.
- Ask about routines to edit or pause them directly in chat. Calendar answers use a compact agenda. Sports scores and standings can show team artwork, and Tot uses cards for weather and build status.
- Scheduled tasks have compact rows with aligned controls. Empty task tabs stay aligned, and Save stays within reach when editing long persona instructions.
- Projects shows T3 import history, disconnect controls and linked-host permissions. Providers lists enabled tools first. Hapstack shows the installed workflow bundle.
- Desktop and host updates refresh the release offer before installation. Settings shows the current update step and download progress. Provider update offers stay available while a version check finishes.
- The composer has a softer surface and accepts drafts while chat history loads. Next-message suggestions are on by default for users who have not chosen a preference. Keyboard focus indicators use a thinner line.

## 0.26.0 - 2026-11-18

Published as [`v0.26.0`](https://github.com/hapwi/tot/releases/tag/v0.26.0) from `ed8365a86e5b6c1c40ab273e933295ab605141ad`. GitHub release `449508914` is Latest stable with twelve verified assets.

See provider limits directly in chat and schedule routines around quota resets.

- Ask about one provider or all of them to see the remaining quota and reset times. Each card saves the reading and opens the live Usage view.
- Routines can run a chosen number of minutes after a provider’s reported reset. If the reset time is unavailable, Tot keeps the routine pending.
- Scheduled tasks show the next runs first and paused routines last. Edit or delete a routine from its row, or attach several routines to a chat message.
- A successful retry clears the failure badge from the chat summary. Individual attempts are still visible in activity details.
- “Worked for” now counts the time Tot spent running and excludes time spent waiting to start or between scheduled runs.
- Centered dialogs keep a margin on narrower desktop windows. Dragging items in the browser now respects the action timeout.
- Usage reports keep known token counts when a provider returns incomplete price information.

## 0.25.0 - 2026-11-18

Published as [`v0.25.0`](https://github.com/hapwi/tot/releases/tag/v0.25.0) from `d7f1dd2453343f0fd70bb04b94cb37a5972c3b8d`. GitHub release `449438840` is Latest stable with twelve verified assets.

Tot can file local project issues, steer ongoing work, and customize the interface directly from chat.

- Project workers can manage queued messages, pending questions and thread transfers with the grouped T3 tool names. Existing calls continue to use the same execution and approval handlers.

- Project threads can link a stack of pull requests in one tool call and remove links by their last known PR state.

- File project issues in Tot Tasks from chat. Local issues support comments, open and closed states, labels, assignees, and thread links. Filed items appear in Up next, ready to discuss without starting a worker.

- Tool discovery reads every catalog page and reuses browser schemas across repeated lookups. Project tools avoid a redundant network round trip, and the MCP client matches streamed replies to the call that sent them.

- Tot loads a shorter default chat prompt. Personal settings and the pinned skill location follow the shared instructions, and Tot consults the worker and delivery guides for SSH delegation and post-merge cleanup.

- In chat, `/customize` takes a plain-language style request directly to Tot, including while a persona is selected. Tot can add a focused change to a long stylesheet and detect edits made in Settings before saving.

- Edit interface CSS in Settings → Appearance. Preview on this device, save to update connected web and desktop clients live, and undo or remove a style from a paired device. Opening Tot with `?defaultStyle=1` temporarily uses the default styling for recovery.

- Automatic follow-ups across Tot, personas and workers keep their message when the provider is waiting or compacting. Concurrent commands verify their thread before acknowledging a retry. Claude can receive eligible delegated results at its next tool boundary. Live persona updates read the affected thread and catch up on changes received during a refresh. Rolled-back runs leave the working state across chat, personas and project workers.

- Chat opens with less JavaScript. Tot loads work-area panels, Settings pages and companion choices as you use them. Desktop can show its connection screen while the host starts. Connection checks avoid reading the project inventory, versioned interface assets can stay cached, and update downloads skip duplicate progress events.

- Follow-ups preserve active project and persona work. Tot answers quick questions more briefly and carries the original request through background work.
- Reply to a persona in the same chat to reach the exact thread. Tot recovers accepted persona replies after a lost acknowledgement and can answer a persona's questions in its originating thread.
- Project workers and private helpers get Tot's exact Hapstack pin for engineering work without a separate plugin install. Fixed-time routines explain missed runs and can catch up once when requested.
- iPhone web app dialogs stay above the keyboard toolbar and clear the notch in landscape. Notification taps open their work once Tot reconnects.
- The iPhone web app keeps the chat composer controls above the keyboard’s floating toolbar.
- Usage opens with cached subscription limits and refreshes in the background. Provider filters cover external usage links, failed account checks stay visible, and Claude pool totals and upcoming refills use the right limits. Reset credit confirmation uses the same account report as the displayed balance.
- Open a persona or worker thread in the work area to see its provider and model. The display follows the active run when the thread is working.
- Persona follow-ups steer the active run using its current provider and model. Tot checks for unfinished work when a persona reports that it left an authorized step unresolved.
- The Mac passkey bridge keeps silent sign-in checks out of its interactive prompt. Mac builds with Apple’s browser-passkey profile can open HTTP and HTTPS links sent to Tot by macOS.

## 0.24.0 - 2026-11-17

Published as [`v0.24.0`](https://github.com/hapwi/tot/releases/tag/v0.24.0) from `f5240e94c266a4481a2ff3037abba6051ee1596b`. GitHub release `449128548` is Latest stable with twelve verified assets.

Usage opens with the latest available subscription limits, and controls and loading states are easier to read across Tot.

- Usage shows subscription limits only. See the percentage left in each session and weekly window, how usage compares with the time remaining, when each window resets and any available reset credits.
- Tot starts loading limits as soon as it connects. Once available, limits stay visible when you reopen Usage or refresh. Tot labels old readings, overdue resets and providers it has yet to check.
- Header and work area controls are quieter, Tasks hides zero counts, and loading placeholders are visible in dark mode. Settings and mobile headers have more consistent spacing.
- If Tot can’t load, it follows your system theme and offers a Reload button. Onboarding explains how to connect a provider when the host has none.

## 0.23.0 - 2026-11-17

Published as [`v0.23.0`](https://github.com/hapwi/tot/releases/tag/v0.23.0) from `548445d8c8f9b72772ebd74b0d440c30dae41f01`. GitHub release `448630394` is Latest stable with twelve verified assets.

A consistent neutral interface, better browser appearance and more direct follow-through on missed work.

- The web app, desktop and startup screens use Inter, regular and medium text weights, clearer neutral dark colors and consistent 8–12px corners. Existing Hugeicons remain in use.
- Tot’s guidance now treats a follow-up pointing out missed work as a correction: acknowledge the gap and continue the authorized task in the same reply, keeping the full original request and existing pauses or approvals.
- Fixed websites appearing light when Browser appearance is set to System. Shared browser pages follow the controlling device’s dark or light preference, while explicit per-tab choices stay in effect.
- Browser settings explain passkey availability and how to use an external browser when needed. Mac builds with an Apple-approved browser-passkey profile can offer Apple Passwords and enabled third-party providers such as 1Password, with account selection and safeguards when tabs or pages change. This release does not enable the native sheet without that profile or add password-manager extensions on Linux.

## 0.22.3 - 2026-11-17

Published as [`v0.22.3`](https://github.com/hapwi/tot/releases/tag/v0.22.3) from `9a81fbc8c532ed715647c82bfaa069c70f29cb68`. GitHub release `448544866` is Latest stable with twelve verified assets.

- Closing Tot clears the work area, including when the hosting window moves to the tray. Reopening starts with an empty work area while keeping the preferred panel width.
- Browser pages receive their selected desktop dimensions before the first site's scripts run. Dimensions survive navigation, and agent input waits for resizing to finish before mapping a click to the page.
- Independent jobs in Tot's conversation keep separate browser tabs. Tot, personas and workers open a fresh tab unless reuse is explicit. A related follow-up can continue its original job; another unfinished job's page is protected from reuse.
- Browser observations wait briefly for your typing to finish, then continue from the updated page. Delayed agent input is marked when it actually runs so it is not mistaken for your input.
- Answering an in-app question keeps Tot's tools connected to the live request and its original browser. A sign-in-blocked request gives a concrete resume step, and narrower stops are instructed to preserve other authorized work.

## 0.22.2 - 2026-11-17

Published as [`v0.22.2`](https://github.com/hapwi/tot/releases/tag/v0.22.2) from `4020fe74b08dcc7e9588ae426f2eb2f48457f981`. GitHub release `448488670` is Latest stable with twelve verified assets.

- Personas are instructed to check each requested research source and category, save dated evidence and identify gaps before calling an analysis complete. Short answers and test runs keep the requested research scope, including both teams’ records and requested team and player statistics.
- When search or fetch cannot read a public source, Tot and personas try its normal browser page before calling it unavailable, while respecting the access gates the page actually presents.
- Opening a menu over a responsive browser page no longer resets its size behind the menu. Browser and chat updates avoid repeatedly rearranging the page, reducing unnecessary flashing.
- Tot, personas and workers can close tabs they created when their work is done and reopen them when needed. Their instructions call for this cleanup while keeping user tabs, ongoing work, pending approvals and pages with unsaved changes protected.

## 0.22.1 - 2026-11-17

Published as [`v0.22.1`](https://github.com/hapwi/tot/releases/tag/v0.22.1) from `a75b14c85b793a7da7b94748c9f2be8d8f2366ea`. GitHub release `448433488` is Latest stable with twelve verified assets.

Worker follow-ups stay pending until delivered, local source stays available, and conversation details stay quieter.

- Message timestamps sit beside Copy and Reply below the answer, appearing on hover or keyboard focus, with the full date in a tooltip.
- A persona answer relayed before its last tool finishes is not posted again when its run completes. Personas are also instructed to avoid repeating questions already answered during ongoing work; follow-through requests ask for new results rather than a recap.

- Tot can deliver tools from a live run marked waiting when no user decision blocks it, while preserving stopped-run, session and approval checks. Attempted worker follow-ups stay pending until their exact worker accepts them; ending a reply or finishing an earlier task no longer silently drops the instruction.
- Tot and personas default to search, fetch or connected tools for public information, reserving managed browser tabs for requested browsing, account actions, interactive sites and visual inspection.

- Local projects need no Git repository or remote. Workers keep source in its original folder when a new worktree would omit uncommitted or untracked files or start from an empty commit, and distinguish missing source from missing Git metadata. Tot also checks a changed worker run before retrying a correction, keeping routine ownership recovery out of the user’s task.

- Usage has a compact toolbar and summary layout, with consistent provider and period menus, segmented metric controls and loading placeholders. Recorded usage appears independently of provider limits and stays visible during refresh; reopening reuses the last result while updating it.

## 0.22.0 - 2026-11-17

Published as [`v0.22.0`](https://github.com/hapwi/tot/releases/tag/v0.22.0) from `edd347e08373856ee8b9df8c4d71a05f6952337f`. GitHub release `448338583` is Latest stable with twelve verified assets.

Usage and provider limits join Tot, with steadier background browsing and better persona follow-through.

- Open **Usage and provider limits** from the conversation header to see recorded tokens, estimated cost, cache savings, sessions and breakdowns by provider, model or time. Filter by provider or date, check which sources could be read, refresh prices, and set custom model rates or mappings.
- Provider limits show remaining quota, when it was checked and when it resets, including accounts from connected limit sources. Using a reset credit asks for confirmation. Missing limits stay unknown, and records without a price are not counted as free usage.
- Tot and personas can check reported provider limits and recorded usage before planning work near a limit. These reports never change providers or override stops and approvals.
- Browser clicks and scrolling now line up with controls in a scaled responsive view. Watching an agent no longer repeatedly resets an unchanged viewport or scrolls a visible control just to place the cursor.
- Background browser tabs stay hidden during captures. The agent cursor follows its mouse events without expanding the page's scroll area.
- Browser actions cope with a row being replaced before a click, and explain when a target matches several controls instead of calling it an invalid locator.
- Tot catches more unfinished persona replies, such as “I still need to fix the roster conflict,” even when they include a result card, and follows up within the existing permission and retry limits.
- Personas read their skill and Tot's rules from files, instead of putting a long copy of both into the conversation as your message. Changes send a short notice to re-read them.
- Project workers can manage their project's routines when your request asks for it: list them, create one, change its title, prompt, schedule or time zone, and pause, resume or delete it. Each change must quote your words from the task. Routines owned by Tot or a persona stay with Tot and that persona.

## 0.21.2 - 2026-11-16

Published as [`v0.21.2`](https://github.com/hapwi/tot/releases/tag/v0.21.2) from `94664ebd5191c6c5794cb48ced348e3494655632`. GitHub release `448209110` is Latest stable with twelve verified assets.

- Tot's workers use only the Hapstack version built into Tot. Every Hapstack skill a worker applies is read from Tot's pinned copy, never from a separately installed Hapstack plugin that may be older. If the pinned copy can't be read, the worker says so and works without it instead of quietly switching to another copy. The Hapstack copy that ships inside Tot moves from 0.4.4 to 0.6.0, matching the version Tot's updater already keeps current.

- Every header button now shows the same hover tip as Settings. Tasks (with what's active), Project changes and Running agents (with how many need you) gained tips in place of the browser's plain title or nothing. Tips stay hidden while their menu is open.

- The desktop apps ship a much smaller built-in host: it now includes only the packages the host actually runs, not the web interface's libraries, which already ship prebuilt. Its node_modules drops from about 39,000 files to under 900, so Mac builds notarize faster (Apple's notary service slows with the number of files it scans) and both apps download and install less.

## 0.21.1 - 2026-11-16

Published as [`v0.21.1`](https://github.com/hapwi/tot/releases/tag/v0.21.1) from `b192ad86ad66acd276b33079fb2540931211d346`. GitHub release `448193400` is Latest stable with twelve verified assets.

- Tot briefs its project workers, personas and helper agents the way good agent prompts are written: as direct instructions with the goal, why it matters, the context they lack, constraints and what done looks like. A change you make mid-task reaches the worker as the updated instruction instead of "The user says…" or "The user interrupted to add…", and your request to a persona arrives as the request itself.

## 0.21.0 - 2026-11-16

Published as [`v0.21.0`](https://github.com/hapwi/tot/releases/tag/v0.21.0) from `7de5b87541a86e21a9579cffc98608b2712cb544`. GitHub release `448183052` is Latest stable with twelve verified assets.

- Hover tips no longer linger after a dialog or menu closes. Closing Settings by clicking outside it, or with Escape, returns focus to its button without popping up the button's "Settings" tip; tips still appear on hover and when you Tab to a button.
- Updates show what's happening at every step. An update found in Settings on the hosting computer now appears in the top-right update button right away. Installing shows its steps (saving your work, preparing the update, restarting Tot) instead of appearing to do nothing. Updating the hosting computer, from it or from another device, shows a real download bar and a Starting, Downloading, Installing timeline that refreshes every second while the update runs. The restart reads as "Restarting Tot on the hosting computer" instead of a warning, and the header ring fills on remote devices too.
- Personas and Tot talk both ways. A persona can message Tot when it needs something only Tot can do or know: a question about your wider context, work to hand off (such as a software project), a blocker, or an update. Tot answers in the persona's thread, and the persona carries on. Personas also consult each other on their own when a request touches another persona's job, and can follow up with the same persona when its answer raises more questions (up to three times per persona and six per request).
- Tot keeps personas moving. When a persona's reply to your request stops at a plan, a promise, an offer or an admission that nothing is built yet, Tot checks it and sends the persona a follow-up to do the work, so you don't have to push. Tot does this at most twice per request, stays quiet when the reply is complete or genuinely needs your decision, and leaves scheduled routine runs alone.
- Importing browser cookies works without spurious failures. A few cookies Tot's browser can't store no longer fail the whole import with a disk-space error; the import completes and says how many were left out. Cookies from Zen, Firefox and Helium that Chromium refuses (a non-secure duplicate of a secure cookie, SameSite=None without Secure, malformed __Host-/__Secure- cookies) are fixed up or left out before writing. When the keyring is unlocked but no longer holds a browser's cookie key (for example Edge), Tot says so instead of asking you to unlock the keyring.
- Personas act on what you mean instead of only answering the literal question. "Can you run simulations?" or "we need this to be really good" now means doing that work in the same turn: building and running the scripts or tools it needs and applying the result to the current task. A persona no longer ends a reply with only a plan or a promise, and no longer treats editing its own instructions as the work. Tot follows the same rule for goals and quality requests in the main conversation.
- Tables in replies read as part of the answer: open rows with hairline separators, cells that wrap instead of being cut off with an ellipsis, short values kept on one line, aligned numbers, and a copy button that appears over the corner on hover instead of leaving a gap under every table. Only tables wider than the reply scroll sideways, with a thin scrollbar and a soft fade at the edge that has more to see.
- Reply headings have clearer levels, and links use a quiet underline instead of the accent color.
- Fantasy matchup cards accept fractional points, and malformed result-card payloads stay out of chat instead of exposing formatting errors or raw JSON.
- Personas carry out authorized account work in their own managed browser tabs, prepare any action needing approval, and execute it themselves once approved instead of giving the user website instructions.
- Worker replies show the complete saved answer, preserving tables and result cards without character-count notices or an extra display cutoff.
- Persona replies read like Tot's own turns: each starts with the persona's picture and name in the same header Tot uses, with consecutive messages under one header, instead of an indented block that repeated the name above every message.

## 0.20.0 - 2026-11-16

Published as [`v0.20.0`](https://github.com/hapwi/tot/releases/tag/v0.20.0) from `576774ac06cc93b854cfa390d1498e80c81f859a`. GitHub release `447496381` is Latest stable with twelve verified assets.

- Clearing finished tasks (Clear or Clear all) works from other machines paired with full control instead of failing with "This device has not been approved for this action." Read-only machines still can't clear.
- Tot introduces itself by name and role without the repetitive "your Tot Bot" label, and speaks in the first person in replies and task summaries.
- Questions and approvals waiting on you are easier to spot: each one sits in a single tinted band above the composer, says who is asking (Tot, a persona or a project task) and whether it needs an answer or an approval, and no longer appears as a card inside a card. The main conversation’s requests come first, minimized questions keep their source, and a visible count and Next request control help you reach other waiting requests on mobile. A failed approval shows its error beside its buttons.
- Persona setup says when it is waiting on you. **Answer** and **Reply** focus the exact setup question when one is pending, or the composer for a conversational reply.
- Finished worker results read in the thread like a reply, with deployment and other result cards shown in place instead of behind **Details**. A task report appears below its status card instead of folded inside it, with no empty disclosure when there are no extra details.
- Tot's replies read as turns: each starts with Tot's avatar, name and time, then one quiet line saying what it did ("Worked for 1m 12s · searched 2×, ran 2 commands"). The live step stays on the working card above the composer instead of repeating in the conversation. A short "I'll look into it" before the answer appears as a quiet first line instead of a separate message.
- A task's label in the conversation shows once for a run of messages about it instead of above each one, as a small chip. Finished tasks no longer put a check mark beside past messages.
- Calmer conversation layout: Copy and Reply appear once under a reply instead of after its acknowledgement too; work activity steps sit closer together, show failures in red and open with a smooth arrow; headings in long replies get clearer space above them.

## 0.19.1 - 2026-11-16

Published as [`v0.19.1`](https://github.com/hapwi/tot/releases/tag/v0.19.1) from `db9fa3532fb7a4d13d172e0022b1becbddba72b5`. GitHub release `446695864` is Latest stable with twelve verified assets.

- Worktree cleanup finishes on its own after work is merged. A project checkout you are using (on another branch, with local changes or running work) no longer holds every cleanup in that project: Tot leaves it exactly as it is and still removes the delivered worktree and its branches. A worktree waiting for its work to reach main is checked again as soon as main moves instead of up to an hour later.
- Projects without a git remote no longer report their worktrees as failed cleanups.
- Linux and Mac release builds remove temporary staging and verified intermediate packages. Release closeout removes published installer duplicates after confirming an independent matching installation, while preserving receipts, logs, installed apps and data.

## 0.19.0 - 2026-11-16

Published as [`v0.19.0`](https://github.com/hapwi/tot/releases/tag/v0.19.0) from `1d7db67676f8fdd9dfb0c0d50abcad804018529e`. GitHub release `446457723` is Latest stable with twelve verified assets.

- Tasks has a **Done** tab again: recently finished tasks stay there until you clear one or choose Clear all. Clearing only hides history.
- Redesigned task view in the work area: the full title once at the top with a status pill, project and update time, then Needs you, Now, Result, work conversations, plan, delivery and your request. Worker conversations with a clipped name show the task's name instead.

- Tot can open and use the browser when it answers a finished worker, such as opening the finished preview, instead of failing with "no current Tot Chat ownership transfer".

- Faster updates and starts on Linux: Tot unpacks each AppImage version once and reuses it, instead of unpacking about 300 MB on every launch. A found update downloads and unpacks in the background, so choosing Update restarts right away.
- The Tot host answers as soon as its own state is loaded instead of waiting for its chat backend's authorization, projects and provider discovery, which shortens the "Starting Tot" step after an update.

- The work area's resize handle is a small grip centered between the two panels. Double-click it (or press Enter on it) to split the conversation and work area evenly.

- Worker threads Tot launched show their provider icon, model and project instead of "?".
- Worker threads have one compact header with the provider, status, live timer, project, model and a Read-only badge. The footer is gone.

- Browser tabs Tot opened show a small mark on their icon instead of an "Opened by Tot · Manual browser" line under the toolbar.

- Rename tasks whose title was cut off mid-sentence ("…with a") with a generated name built from Tot's label and your request.
- Opening Tasks no longer outlines the first tab or any other control.

## 0.18.0 - 2026-11-15

Published as [`v0.18.0`](https://github.com/hapwi/tot/releases/tag/v0.18.0) from `48a5526872502e5a218750f284229c23b103b7ad`. GitHub release `446420317` is Latest stable with twelve verified assets.

- Add **Suggest my next message** in Settings → General. After Tot replies, an empty composer shows a likely next message from Codex or Claude; press Tab (or tap **Use suggestion** on a phone) to use it, or Escape to dismiss it. It is off by default, and Tot's project workers never generate suggestions.
- Stop rereading git state every minute for threads whose pull request was merged or closed. Fresh git state is read only when an answer would settle the thread.
- Give tasks a short generated name when their title would only repeat your request, using the same model that names T3 threads. Your renames and the titles Tot chooses still take precedence.
- Keep the computer from sleeping while Tot or its workers are running, then let it sleep a minute after work stops. Closing a laptop lid still sleeps it.
- Show each task's result summary in "While you were away", so a row says what was done instead of only repeating your request and "Done".
- Remove a task's worktree automatically once its pull request is merged with the exact checkout head. Worktrees with uncommitted changes are still kept. Other cleanup rules stay off unless you turn them on.
- Type `/customize` in the composer to have Tot restyle its own interface with custom CSS, applied live on web and desktop. The CSS cannot load remote files. Settings → Appearance can undo the last change or remove the custom style.

## 0.17.7 - 2026-11-14

Published as [`v0.17.7`](https://github.com/hapwi/tot/releases/tag/v0.17.7) from `94b1f0c5e1d3e470fa858675952cb16b07880b10`. GitHub release `445048635` is Latest stable with twelve verified assets.

- Accept the research, retained-follow-up and project-worker IDs returned by Tasks when closing out old work. Clearing a task preserves its history and holds, never marks it complete, and still refuses active workers.
- Reduce host update setup after restart: start the engine from the verified versioned host bundle instead of copying its dependencies again, and clone cleanly stopped databases where supported. Preserve SQLite backup for live or uncheckpointed databases and retain guarded shutdown, ownership checks and rollback.

## 0.17.6 - 2026-11-14

Published as [`v0.17.6`](https://github.com/hapwi/tot/releases/tag/v0.17.6) from `04b2569b44a248e6d37347c296484cf23682ad29`. GitHub release `444933721` is Latest stable with twelve verified assets.

- Keep Tasks focused on current unfinished work. Completed tasks leave immediately, the history tab is removed, and opening the popover uses the existing live task list without a loading request. Explicit unfinished follow-ups keep their own next step instead of being called queued or completed; real queued work is no longer labelled Working.
- Show a polished updating screen with a progress bar, short stage labels and the Tot companion. Hide the address and disabled recovery buttons during normal updating and connecting. Keep useful recovery actions and connection details for actual failures, and respect reduced motion.

## 0.17.5 - 2026-11-14

Published as [`v0.17.5`](https://github.com/hapwi/tot/releases/tag/v0.17.5) from `c981a3e60e538db190fccaf692d225a2200281d3`. GitHub release `444902182` is Latest stable with twelve verified assets.

- Serialize the desktop's startup, recovery and post-update page loads so a successful local update does not show an aborted-navigation error or require Retry Tot update. Keep update progress until the refreshed interface finishes loading.

## 0.17.4 - 2026-11-14

Published as [`v0.17.4`](https://github.com/hapwi/tot/releases/tag/v0.17.4) from `1bbeaeaa6c014b079d3d587e883834bc21e00ec1`. GitHub release `444872998` is Latest stable with twelve verified assets.

- Keep finished research, paused work and stale unstarted requests in Tasks history instead of showing idle work as Active or Up next. Only current execution spins; every tab shows a consistent count, including scheduled routines and zero counts. Retain earlier unfinished requests and their exact blockers without completing or deleting them.

## 0.17.3 - 2026-11-13

Published as [`v0.17.3`](https://github.com/hapwi/tot/releases/tag/v0.17.3) from `7e0853df070d52f3fcfe3f268313a78f3eb2513d` using native local builds. GitHub release ID `444782347` is Latest stable with twelve verified assets, including both native build receipts. The Mac app is Developer ID signed, notarized and stapled; both platforms passed asset verification and started their packaged host, native backend and desktop entry with isolated state. Publication did not install or restart either machine.

- Show Tot as working only for its foreground turn. Workers and personas keep their own activity cards while a delegated parent waits for completion. Shared runtime guidance requires an accepted dispatch before claiming work started, durable retention of deferred steps, and ending the foreground turn after a handoff.

- Keep a generated image's Download link as a link when that same image is already shown. The link is no longer converted into a second full image preview.

- Add native Copy image and Save image as actions to chat images, including expanded previews and blob-backed generated images. Saving prompts for a destination and keeps the original image bytes.

- After a research result is delivered, queue one continuation check for retained next steps such as creating an image. Continue each step under its own saved request instead of trying to borrow the research notification's authority. Stops, holds and pending decisions remain in force.

- Show accepted private research in Tasks, with its exact child thread and live state. Keep finished research open until Tot delivers its result. A rejected follow-up now explains that the original job was not stopped and how to select its retained request before continuing.

- Inspect the same browser tab after a failed agent action or wait, including a screenshot unless explicitly disabled. Keep the original action outcome and forbid automatic replay, so a blocked click can reveal a dialog instead of being treated as a broken browser. Retain Playwright's blocking-element reason in timeout errors, following T3's browser implementation. Shared agent guidance now calls out stale refs and controls behind overlays.

- Show the local connection screen and installation progress while Tot's backend updates. Automatic update checks wait for the workbench to connect and retry temporary failures instead of leaving a startup error until Try again is clicked.
- Hide idle saved persona chats from the live activity menu; show only conversations working or waiting for a response.

## 0.17.2 - 2026-11-13

Published as [`v0.17.2`](https://github.com/hapwi/tot/releases/tag/v0.17.2) from `ae6bf0c2670f5695c9560c059ee11b53f838fbb2` using native local builds. GitHub release ID `444751628` was published on 2026-11-13 with twelve assets, including both native build receipts. Publication did not install or restart either machine.

- Tot answers quick questions directly instead of announcing "I'll check…" before every lookup, reuses what the conversation already established, and fetches only what is missing. It still says what it is starting before longer work such as project threads.

- Name persona threads by their engine titles instead of the raw text of the latest message or "Independent thread". Idle threads say Idle instead of "Previous work".
- Fix agents and personas failing to open browser pages since 0.16. Tabs Tot opens for an agent are marked as Tot-requested, which requires a request identity the agent path never supplied, so every opening failed with "A stable Tot preview request identity is required."
- Give each Tasks tab its own empty state with an icon, what belongs there and one next step, and show older tasks only on Resolved. "Load more tasks" no longer appears on Active, Up next or empty lists.

- Fix signed Mac updates. Electron's updater needs `app-update.yml` in the app's Resources, which the Mac packaging did not write, so 0.17.0 and 0.17.1 failed with "ENOENT … app-update.yml". The Mac build now writes it before signing, the app writes its own copy if the bundle lacks one, and release verification refuses a Mac app without it. Macs on 0.17.0 or 0.17.1 need this release installed once by hand.

## 0.17.1 - 2026-11-13

Published as [`v0.17.1`](https://github.com/hapwi/tot/releases/tag/v0.17.1) from `17b371d082c31202bd4b3699ea1b0eed68dd8b95` using native local builds. GitHub release ID `444733297` is Latest stable with twelve verified assets, including both native build receipts. The Mac app is signed with Developer ID Application (team `6GM9XG5F45`), notarized and stapled; both platforms started their packaged host and native backend with isolated state. Publication did not install or restart either machine.

- Fix the Tasks panel growing past the window instead of scrolling. The task list's flex sizing overrode its height limit, so a long Active or Up next list could not be scrolled.
- Fix a host crash loop after 0.17.0. A pull request change on a cancelled or stopped task that belonged to the main conversation threw while scheduling a wake, which stopped the host on every tick; such changes are now skipped, and a failure in scheduled task events no longer stops the host.
- Fix the first launch of 0.17.0 on a host still running its systemd or launchd services: the move under the app failed before starting because it read the app's service spec before creating it.

## 0.17.0 - 2026-11-13

Published as [`v0.17.0`](https://github.com/hapwi/tot/releases/tag/v0.17.0) from `09abbf10fdeb133038c607a97c25f5cd9c87b8d5` using native local builds. GitHub release ID `444688819` is Latest stable with twelve verified assets, including both native build receipts. The Mac app is signed with Developer ID Application (team `6GM9XG5F45`), notarized and stapled; both platforms started their packaged host and native backend with isolated state. Publication did not install or restart either machine.

- Organize Tasks into Active, Up next, Scheduled and Resolved, with an always-available add action, readable decisions and retained result history. Selecting a task opens its details; scheduled work shows the same Tot-owned routines with pause/resume controls.
- Bring exact worker reports, changed files, independently verified checks, posted proof, risks and unfinished work together in task review. PR heads are captured with new reports and later pushes mark those reports stale; older or unbound evidence stays explicitly unverified. Detailed evidence loads only when a task is opened.
- Configure per-task reactions to CI, review, conflict and PR-state changes: wake Tot, keep as context or ignore. A durable daily ceiling bounds automatic follow-through. Tot-owned event routines add repository, branch and task filters, deduplication, burst grouping, daily run caps and per-routine authenticated webhooks without granting extra action authority.

- Keep attachment, annotation and result rows attached to their content when lists change. Persona photo previews allocate only after a committed render, folder browsing ignores cancelled requests, and event callbacks use the latest committed chat and browser state.

- Lower the host's steady background work further. Merged-worktree cleanup no longer fetches every idle checkout's remote each minute; a checkout waits out its recheck delay before Git is asked again. Question polling parses its saved questions once per change instead of twice for each of about 290 worker threads every five seconds.

- Replace update dialogs with the header's update control. Check for Updates starts the download when one is found or briefly says Tot is up to date; a failed earlier update shows there instead of in a dialog; and the server inside the app moves to the app's version on its own, without a second "Update Tot" question. Background checks run shortly after launch and every four hours instead of every 30 minutes and on each window focus.

- Sign and notarize Mac releases with a Developer ID and update signed Macs through Electron's updater instead of Tot's own swap script. A Mac release build requires the signing identity and an App Store Connect API key. Macs on an earlier unsigned build move to the first signed release through their existing updater.

- Run Tot's server and engine inside the app instead of as separate systemd or launchd services. Closing the window while this computer hosts Tot keeps it running in the tray, so other devices stay connected and work continues; Quit stops everything. The first launch moves an existing host off its services with the same data, port and identity, and puts the services back if the move fails. Service logs are written beside the app's supervisor in `tot-host/supervisor`.

- Stop updates from keeping copies. A successful host install now deletes its own database backups (they only exist to undo a failed install), earlier host releases and engine copies it no longer uses; one Linux host had tens of gigabytes of these. Desktop installs and launcher repairs no longer save a copy of the launcher and menu entry each time.

- Stop Mac updates from keeping every old copy of Tot. A successful update now deletes the app it replaced, a new download removes any earlier unpacked download, and Tot clears leftover update folders and earlier app copies beside `Tot.app` when it starts, unless the last update failed. The Mac install script also removes the copy it replaces.

## 0.16.3 - 2026-11-13

Published as [`v0.16.3`](https://github.com/hapwi/tot/releases/tag/v0.16.3) from `fe9c16e0c5ff0a71c3bc407ca02e8957aa438b26` using native local builds. GitHub release ID `443993262` is Latest stable with twelve verified assets, including both native build receipts. At the user's request, the Linux host was then updated to 0.16.3 through its host updater; the Mac app was not updated.

- Keep project icons on task cards, the task list and the work area. One failed icon request while the host was restarting showed the folder icon for the rest of the session and erased the saved icon. Failed icons now retry on their own and keep any icon already shown. Activity cards also find their project's icon when a worker doesn't report its environment.
- Remove leftovers. On start, the host deletes records from the private background thread that was removed earlier, about 23 MB on a real host. The backend drops T3's empty web, desktop, mobile and marketing app stubs, their 16 dependency patches and 1,445 locked packages, and T3's desktop, CLI-archive, npm, mobile and Discord release scripts; Tot builds and releases the server with its own scripts. The full backend typecheck now passes.
- Close requests whose tasks already finished. A request kept open for its task closed only when its own chat turn ended, so a task finished later, or dismissed from the Tasks bar, left its request pending forever. A real host had 387 of these, and every unfinished-request check listed them all. Requests now close once their task is dismissed, accepted, or finished with every result told; that host drops to 32.
- Cut the host's background CPU further. The Tasks summary is built once per change instead of on every read (about 1 second each time on a real host database, now reused), task grouping and focused-scope reservations are derived once per change, and the 5-second recovery pass no longer reruns just because connection cursors moved.
- Stop the host from freezing for seconds at a time, which disconnected the app and showed "Reconnecting to Tot" mid-work. Every state refresh looked up each finished worker's report by reading every stored report, and checked each dismissed or accepted task by scanning every work row. Reports now have an index and task rows are grouped once per change. On a copy of a real host database these checks dropped from about 22 seconds to under 0.2 seconds.

## 0.16.2 - 2026-11-13

Published as [`v0.16.2`](https://github.com/hapwi/tot/releases/tag/v0.16.2) from `aa770870b463cdef86c3ffcb869e93061833de47` using native local builds. GitHub release ID `443842195` is Latest stable with twelve verified assets, including both native build receipts. Publication does not install or restart either app.

- Updating a host with many finished tasks no longer stalls it. A conversation task could be closed by its told worker results and reopened for assessment on every pass, so the 0.16.1 host spent its first minute rewriting the same tasks and never answered, and the update was rolled back. Both checks now use one rule, so each task is closed once.
- When a host update is rolled back because the new host never answered, the error now says so instead of reporting a version or identity mismatch.

## 0.16.1 - 2026-11-13

Published as [`v0.16.1`](https://github.com/hapwi/tot/releases/tag/v0.16.1) from `27c6c12a314a4f1b8277b9d0c194edc7003f8adc` using native local builds. GitHub release ID `443819007` is Latest stable with twelve verified assets, including both native build receipts. Publication does not install or restart either app.

- Updating an older Tot host uses its supported chat-state check when the newer update-boundary endpoint is unavailable.
- A failed restart keeps the verified download. Background checks no longer turn "Restart failed" back into a new download, so Try again installs the same update.
- Settings and the top-right updater show the same status and offer the same action, including the host update retry. Installation is disabled in both while the host update runs.

## 0.16.0 - 2026-11-13

Published as [`v0.16.0`](https://github.com/hapwi/tot/releases/tag/v0.16.0) from `e0795e766a645b2ffc1298c30196a9223769623f` using native local builds. GitHub release ID `443798115` is Latest stable with twelve verified assets, including both native build receipts. Publication does not install or restart either app.

- Desktop releases include the shared download verification, update timing and workbench helpers.
- Tot waits until a Codex conversation is idle before changing its provider. Older databases preserve saved model options when upgrading on Node 26, and unreadable provider settings no longer prevent a provider refresh.
- Worktree cleanup preserves checkouts with broken Git links. Fleet requests require the host to have an environment identity, and the backend command help uses Tot's name.

- Tot's bundled backend no longer sends usage analytics to T3 Code's analytics service. Setting `T3CODE_TELEMETRY_ENABLED=true` turns it back on.

- Tasks no longer stay "waiting for workers" forever. A task whose worker runs were all interrupted or cancelled takes the last run's status once an hour has passed with no restart picking it up, and a restart that does continue one reopens the task. Results from before worker reports existed count as told after a day.

- Opening Tot, reconnecting and refreshing the thread list no longer cost the backend most of a second. The thread list scanned every run in the database once per thread, looking for a pending secret request; it now reads only active runs.

- Tot's host no longer asks the backend for a fresh copy of the whole thread list every five seconds while the app is open. It keeps one live thread-list subscription and serves the worker list from it. On a large install each copy cost the backend about 0.8 seconds.

- Leftover worker checkouts that cleanup keeps for the same reason, such as uncommitted changes, are checked less often each time, up to once an hour, instead of every five minutes with a fetch and a backend scan each time.

- A change you send while Tot is replying no longer lets the live turn act on an earlier task after Tot recorded that task's outcome, or on a message whose ownership moved. Tot also no longer refuses to resend a brief it prepared again after its first send with "Prepared content has ambiguous source or track identities".

- Tot's first reply after a restart or update no longer waits 20–30 seconds. Tot's own Codex home shared your Codex session history but not Codex's index of it, so each cold start re-indexed every session first. Tot's main chat and personas now share that index. Memories and logs stay Tot's own.

- You can send Tot a second, separate change while it is still replying to the first, and each change gets its own task and worker. Tot used to file the first change under your newest message, then refuse the second with "This task already has a worker" and fold it into the first worker's run.

- A working persona's card above the composer behaves like Tot's: it stays up through short pauses instead of flickering, slides in and out, and its timer keeps counting instead of resetting.

- A persona's reply appears as soon as the persona finishes. Tot follows the backend's live thread updates instead of rereading each persona thread every two seconds.

- Tot's tool calls no longer fail at random after a short pause with "the connection failed". The host closed idle connections after a few seconds while Tot's model client still reused them; the host now keeps them open longer than the client does.

- A turn cut off by a restart, an update or a provider failure no longer counts as a stop. Tot no longer goes quiet until your next message; it picks the unfinished work up again. Only a stop you ask for pauses Tot.

- A task's status follows its workers, as in Grok Bot: once every worker run has ended and Tot has been told the results, the task takes the latest run's result without waiting for Tot to record an assessment.

- Result deliveries that kept failing count as handled instead of standing as "Saved work needs attention" blockers.

- Worker results that finish close together reach Tot as one message, and Tot answers them in one reply that covers each task. A finished result waits only while another worker in the conversation is still running, and never more than a minute; a lone result is reported at once, and a failure goes out immediately with any results waiting beside it.

- A worker result Tot's backend keeps refusing to take counts as handled after five tries, instead of becoming a "needs attention" item. Its result card is already in the conversation. A result waiting for you to reconnect still waits.

- Tot is told about each worker result once. It is no longer woken again and again until it reports on a result, which used to end with "Tot could not process its handoff after 10 attempts." Results that older versions blocked this way are kept as history rather than replayed into the conversation.

- Worker results and unfinished-request checks now arrive in your conversation. Tot answers them there after its current reply. The hidden background thread that used to handle them and then copy Tot's answer into the chat is gone, so a reply can no longer be dropped in that copy step or stranded by a restart.

- Restarting the Tot host no longer strands Tot's in-flight background coordination. Recovery could run before the background coordinator was ready and hand that work to the project-worker route, which rejected it and left it stuck as recovering.

- Internal coordination entries that were never sent, and that no pending retry still needs, are retired after an hour instead of staying queued forever.

- Tot's working timer counts from when the work began and keeps counting. It no longer jumps back when the run moves from queued to started, briefly disappears during a resync, or restarts when Tot continues the same work after a worker result.

- The host no longer checks every thread of an old unfinished task for questions every five seconds. A thread is checked each pass only while its worker runs and for 15 minutes after it finishes; older threads are checked every two minutes. On a busy host this cut about 120 backend calls every five seconds.

- When a worker finishes, Tot's reply about the result now appears in the conversation after the result card. Previously the reply could be dropped when the worker also sent a handoff, leaving only the card, and Tot was woken again and again for the same result until it gave up.

- Worker results that finish back to back now sit together as one stack in the conversation instead of separate, evenly spaced cards.

- Settings → General keeps the last 20 versions of your custom instructions. Open Earlier versions to read one and restore it. Tot can also tell you what your instructions used to say.

- Ask Tot how many tokens it and its project workers have used in the last day, week or overall. Counts come from provider turns Tot observed; it is not a bill. Turns from before this version count only in the overall total.

- When you report a problem with Tot itself, Tot knows where its own service logs and diagnostics live on the host and reads them before guessing. Restarts, updates and data changes still need your approval.

- Keep the conversation still when activity cards above the composer appear or leave. The space for the activity row stays reserved while the row is empty.

- Keep Tot's working card for the whole run. It no longer disappears when Tot writes a message between steps or while the conversation resyncs, and Tot's subagent cards also stay through a resync.

- Use the T3 Soft theme across the app in light and dark: a soft canvas for the conversation and work area, raised surfaces for cards and the composer, and a sidebar shade around the panes. The default Cobalt companion color uses the theme's blue. Desktop windows and the host connection screens follow the dark theme instead of black, and their buttons use the theme blue instead of lime.

- Fade the conversation out under the header on wider windows, so scrolled text no longer runs behind the companion and controls.

- Remove the gray box that showed behind the composer's rounded corners in light mode.

- Show provider sign-in, routine runs and update status as a dot and label, like statuses in the conversation. Make off switches visible in dark mode.

- Restyle the conversation and its cards. A status is now one quiet signal, a small dot or mark with a plain label, instead of a tinted pill beside an icon. Worker results line up in one column under their title and span the message width. Result cards share one width and surface, with a chevron on expandable sections. Cards sit one surface step above the conversation in dark. Small labels use sentence case.

- Apply Tot's own text sizes everywhere they were set. Class merging read them as text colors and dropped them beside a real color, so replies rendered at 16px instead of 15px and many labels inherited the wrong size.

- Ask Tot to forget something it remembers and it removes that fact, so it no longer comes back in later conversations. Only your own request removes a memory.

- Retry a busy-host update after five seconds instead of thirty, without interrupting the current native turn.

- Download this app's update while the hosting computer is still installing. Install and relaunch wait until that host update finishes, and a failed host update does not install this app.

- Keep the newest 50 knowledge history snapshots in each project. Older snapshots are deleted.

- Keep saved photos readable after the data directory moves. New records store a file name resolved under the current photos directory, and older absolute paths fall back to the same file name when the data directory has moved.

- Keep Tot's own keys, such as the push signing key, out of commands it runs for you. tot_run now matches wait text literally, with | between alternatives, instead of as a regular expression.

- Keep a desktop overlay's click barrier in place while another overlay is still open, and release it only when the last overlay watcher leaves.

- On iPhone, allowing an HTTP site now covers only that address and port, not every port on the same host.

- Cancel downloads from other sites in the desktop main window. The workbench's own file link still downloads, and the in-app browser still blocks every download.

- The Open Settings button in the iPhone pairing scanner opens Settings again.

- Open public names such as `127.example.com`, `localhost.example.com`, and `0.0.0.0.example.com` as remote HTTPS sites in the iPhone browser. Only localhost, its subdomains, `::1`, and `127.0.0.0/8` refer to the phone.

- Replies no longer show part of Tot's hidden memory block when it arrives split across streamed pieces.

- Importing older memory keeps a line even when it appears inside a longer existing line.

- Correcting one saved fact removes only a line that exactly matches it, and leaves other notes that merely contain those words.

- A second resume launch for the same task now waits until the first launch finishes, so two launches no longer run at once.

- Pausing a routine while it is starting keeps that run cancelled.

- Keep other threads' browser tabs listed when the host restarts its browser service. They refresh instead of disappearing.

- Keep an agent thread available while another work-area view covers it, so switching back reopens the same conversation.

- Loading earlier messages no longer adds messages from an older view or leaves the loading state stuck after the conversation reloads.

- The desktop app can stop its local host after the helper process restarts. It still refuses to stop a host it did not start.

- Reject a direct desktop update whose downloaded file does not match its sha256 digest, instead of installing it.

- Keep watching a run after a stop command fails to send. Recovery reads that run without sending the interrupt again, and an explicit stop can still retry it.

- Deny screen capture, clipboard reads, and device access from the desktop window. Notifications, sanitized clipboard copy, fullscreen, and media still work.

- A browser tab that failed to open can be opened again without restarting Tot.
- The fallback page no longer misses an update that arrives while it is already refreshing.
- Closing the QR scanner while the camera is starting turns the camera off.
- App connections refuse site-local IPv6 addresses (fec0::/10), like other private addresses.
- Host install stops when another program already answers on the chosen port, instead of treating any connection error as a free port.
- Host install refuses settings that contain control characters, so a value cannot add lines to the Linux service file.
- Browser automation can open only web addresses in the preview, not local files or browser-internal pages.
- A command that fails to start no longer stops the Tot host.

## 0.15.4 - 2026-11-11

Published as [`v0.15.4`](https://github.com/hapwi/tot/releases/tag/v0.15.4) from `0d3e7d756d68492dc2ced24ed425259577d29c8a` using native local builds. GitHub release ID `442137976` is Latest stable with twelve verified assets, including both native build receipts. Linux passed 22 milestone checks and 1,117 focused checks (one skipped). Both platforms passed packaging, asset verification, isolated packaged host/backend startup and the real desktop-entry check. Mac verification resumed successfully after freeing duplicate temporary build staging; the CI-only LaunchAgent installation/reopen test was not run locally. Publication does not install or restart either app.

- Keep Tot follow-ups immediately sendable while earlier acknowledgements or history are pending. Persist independent message receipts across reloads and reconcile them without automatic resubmission.
- Link messages to their requesting device before dispatch, with link-only recovery if registration is temporarily unavailable, without holding the next draft. Isolate worker observer failures from unrelated Orchestrator V2 requests and accept valid large native projections.
- Reduce notification overhead by reading accepted worker ownership directly instead of loading every historical prompt, and keep notification bookkeeping from invalidating task caches.

## 0.15.3 - 2026-11-11

Published as [`v0.15.3`](https://github.com/hapwi/tot/releases/tag/v0.15.3) from `52a74c7b7646fc1630c715e7dd957b8623df9f4d` using the local release workflow. GitHub release ID `442089994` is Latest stable with twelve verified assets: the standard Linux/Mac updater files and installer, plus two native build receipts. Linux passed 22 milestone checks and 1,088 focused checks (one skipped). Both platforms passed packaging, source/digest verification, isolated packaged host/backend startup and the real desktop-entry check. The CI-only Mac LaunchAgent installation/reopen test was not run locally. Publication does not install or restart either app.

- Build, validate and publish desktop releases locally on Linux and Mac, preserving updater assets and exact source checks without consuming GitHub Actions. Automated workflows are manual-only while the account is limited.

- Let active personas create one-time reminders and manage their own routines directly, with the user's scheduling instruction and an exact saved receipt. Preserve persona ownership and prevent scheduled jobs or helper completions from creating new routines on their own.
- Let phone and PWA requests use connected desktop browsers in the background, preferring the hosting workstation and selecting another available desktop when needed. Keep each request on its selected browser, while native desktop requests continue using their own local browser and sign-ins.
- Keep loaded conversations sendable during history replay and reconnects. Accept valid large history frames without repeatedly closing the connection, and allow saved-message recovery while replay catches up.
- Show direct persona messages immediately from durable local receipts, accept follow-ups without waiting for earlier acknowledgements, and retain exact recipients and attachments for retry.
- Keep autonomous browser tabs and their page popups in the background without opening the work area; retain normal foreground popup behavior.
- Reuse unchanged work summaries during live updates to reduce repeated database reads and history processing on busy hosts.

## 0.15.2 - 2026-11-11

Published as [`v0.15.2`](https://github.com/hapwi/tot/releases/tag/v0.15.2) from `6b83d2d7deebe10f9a6e594abe5a6acccc5e64d4`. Both platform jobs in [release workflow run 43072553570](https://github.com/hapwi/tot/actions/runs/43072553570) passed packaging, asset verification and isolated startup. GitHub blocked the final publication job because of the account's Actions limit; the existing local publication command verified and published the ten release assets instead. Publication does not install or restart Tot.

- Steer an active persona with follow-up messages instead of waiting for its turn to finish. Clear the composer when a persona message is saved, preserve newly typed drafts, and settle follow-ups against their shared run.
- Keep browser tools discoverable while personas reconnect with connected apps enabled. Preserve an in-flight tool's original request when a normal follow-up steers the same run; real stops and session changes still revoke access.

## 0.15.1 - 2026-11-11

Published as [`v0.15.1`](https://github.com/hapwi/tot/releases/tag/v0.15.1) from `e9e7d1d14c255bf5f0c23abef8d1ab8b34d37334` by [release workflow run 43065926985](https://github.com/hapwi/tot/actions/runs/43065926985). GitHub release ID `441963247` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac. Both platforms passed packaging, asset verification and isolated startup, including the real Mac desktop entry. Publication does not install or restart Tot.

- Fix desktop startup after updating so the hosting app can restart its existing backend and connected devices can reconnect.

## 0.15.0 - 2026-11-11

Published as [`v0.15.0`](https://github.com/hapwi/tot/releases/tag/v0.15.0) from `e64e74c89e4e0f34b010764c106801aca5884f5d` by [release workflow run 43056670966](https://github.com/hapwi/tot/actions/runs/43056670966). GitHub release ID `441924036` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Publication does not install or restart Tot.

- Choose six simpler companion designs—Seed, Cushion, Sprout, Comet, Fold and Bean—in twelve colors, with animated eyes, blinking, mouth expressions and movement. Preview expressions in Appearance settings and keep existing classic choices and reduced-motion support.
- Create and review personas in one updating card. Address specialists by name, keep a selected persona attached for follow-ups, inspect their independent threads and answer their questions directly in the main conversation. Show each persona's own activity without incorrectly marking Tot as working.
- Let personas discover saved peers and request bounded advice through Tot's orchestration while preserving private histories, account permissions and the original request's limits.
- Schedule one-time or recurring work for Tot, personas and explicitly selected local projects. Keep each project occurrence bound to its own worker, saved access limits and delivered result, with clear owner labels and retained history.
- Present sports, calendar, weather, travel, deliveries, email, markets and project status in dedicated chat cards with meaningful colors and artwork. Keep sports cards focused on teams, logos, score, status and date; remove box-score loading and outbound card links.
- Give calendar cards a red-and-white date block, separate holidays, all-day events and timed appointments, and preserve event colors. Keep events visible when a connector omits timing, clearly mark unconfirmed times and avoid guessing timezone offsets.
- Show actual image-generation progress in chat with a subtle animated placeholder, clear completion and failure states, and persona image results delivered into the main conversation.
- Select installed provider apps, plugins and skills with `@` in chat, persona setup and routines. Prefer available connected tools before browser fallback, keep references with saved work, and distinguish provider apps from direct connections. Mark Apps & connections as Alpha.
- Identify native Tot tools correctly and avoid redundant prompts for ordinary persona skill reads and native operations. Offer persistent approval choices where the provider supports them, preserve account-action gates, and keep model, reasoning, access and Hapstack controls together.
- Keep replies tied to their original message with a compact source preview. Make specialist handoffs natural, retain quoted context and keep questions addressed to Tot in the main conversation.
- Share repeated tool discovery work and retain Hapstack guidance across project-worker follow-ups. Keep healthy conversation streams usable while acknowledgements and background activity catch up.
- Keep independent browser tabs at full view size without taking foreground focus. Preserve the requesting computer, tab ownership, human control and screenshot coordinates.
- Remember desktop window size, placement, maximized and fullscreen state, and recover reachable placement after display changes. Support exact private Mac snapshots from manually requested main commits.
- Simplify onboarding, project import, settings and first-conversation prompts. Improve provider extension availability, manual provider updates and settings placement in narrow desktop windows.

## 0.14.0 - 2026-11-10

Published as [`v0.14.0`](https://github.com/hapwi/tot/releases/tag/v0.14.0) from `cbb3f473aa429786b7f22f5571213d20283f967a` by [release workflow run 42760323503](https://github.com/hapwi/tot/actions/runs/42760323503). GitHub release ID `439969348` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Publication does not install or restart Tot.

- Route native project-worker browser tools through the accepted request’s exact Tot computer. Workers can claim and release individual local tabs across projects, with active-owner and human-input checks, and recover uncertain claims from device inventory without reopening pages. Background browser openings keep the foreground tab in place.
- Probe browser offline hints before replacing a healthy chat connection, and automatically check uncertain message delivery while history catches up without resending messages.
- Honor the configured ignored-file rule during managed worktree cleanup, so dependencies, build output and local environment files do not block eligible merged worktrees under the default policy. Preserve active work, tracked/untracked edits, handoff evidence and explicitly stricter settings.

## 0.13.0 - 2026-11-10

Published as [`v0.13.0`](https://github.com/hapwi/tot/releases/tag/v0.13.0) from `93ea3847fd48b6483164089465cd4276f60a766d` by [release workflow run 42754698060](https://github.com/hapwi/tot/actions/runs/42754698060). GitHub release ID `439939245` contains ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Publication does not install or restart Tot.

- Update the hosting app and backend together from Tot, including requests from connected controllers, with clearer progress and recovery after failed updates.
- Choose whether eligible working threads resume automatically after updates. Existing user and project preferences, stops and pending decisions stay in place.
- Start project workers and send active-worker follow-ups through Tot's native backend while retaining task ownership, selected models, workspace boundaries and permissions.
- Keep loaded conversations usable while history catches up. Recover failed history updates without disconnecting healthy connections or disrupting an in-flight message.
- Give the composer a clearer raised surface and border, including in dark mode.
- Tie local hosting to the desktop app: opening the hosting app starts its backend, and quitting stops it. Connecting clients leave their remote host running.
- Clean up verified delivered worktrees and branches after inactive worker turns, including failed or interrupted turns, while preserving active work, unique local files and thread history.

## 0.12.0 - 2026-11-10

Published as [`v0.12.0`](https://github.com/hapwi/tot/releases/tag/v0.12.0) from `3026b75ac4995feb945ba9fc5d65a4c6041049a7` by [release workflow run 42744339676](https://github.com/hapwi/tot/actions/runs/42744339676). Release ID `439876625` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Keep released hosts self-contained so paired-host controls work without a development checkout.
- Display local screenshot links inline in Tot assistant replies, including saved worker updates, with authenticated image loading, retry and full-image expansion.
- Keep worker reporting on reachable channels. Refresh follow-up endpoints and use native thread results when private reporting is unavailable.
- Connect other Tot hosts in Settings → Projects. Inspect their projects, threads, provider readiness and pending questions; answer questions and one-time approvals within the granted permissions. Remote job launching remains unavailable.
- Watch project threads on the current or paired hosts. Deliver new results, failures and requests without flooding chat with old history; preserve watches across reconnects and keep the main conversation available.
- Rename, pin, snooze, settle, archive and mark project threads unread without changing task completion. Preserve active work and pending requests.
- Pause and resume Tot in Settings while retaining the same conversation, queued messages and drafts. Keep uncertain retries tied to the original pause cycle.
- Keep coordinator and delegated-result reads efficient as conversation history grows, while preserving task ownership and access checks.
- Preserve user-written AGENTS.md and CLAUDE.md notes when refreshing Tot's workspace guidance.

## 0.11.1 - 2026-11-09

Published as [`v0.11.1`](https://github.com/hapwi/tot/releases/tag/v0.11.1) from `76a8425efd008209e226ee6f0d557c4db0b8f28a` by [release workflow run 42711694272](https://github.com/hapwi/tot/actions/runs/42711694272). Release ID `439707617` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Keep loaded chat usable while history catches up on an authenticated live connection. Send and echo new messages without waiting for the replay marker, while preserving initial-load, disconnect and uncertain-delivery guards.

- Keep persona browser-tool discovery independent of provider-backed conversation reads during startup, avoiding a circular startup wait. Preserve live scope, account and device checks for every action.

## 0.11.0 - 2026-11-09

Published as [`v0.11.0`](https://github.com/hapwi/tot/releases/tag/v0.11.0) from `bbc86017dd9911cb73301d8e8f32864779ffa17c` by [release workflow run 42708007741](https://github.com/hapwi/tot/actions/runs/42708007741). Release ID `439698625` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Use a Tot-owned synchronization lifecycle: allow slow snapshot replay, preserve healthy sockets when a subscription stalls, resume saved cursors and avoid reconnecting merely because the page was asleep.
- Combine the composer’s model and reasoning-effort choices in one searchable popup. Keep the popup open while choosing, show supported effort levels beside the models and retain keyboard navigation and saved choices.
- Display images from Tot thread replies through signed assets on the owning host, including workspace-relative and local screenshot paths. Add retry for failed image loads and retain full-image expansion.

- Keep healthy conversations connected when a busy host takes up to fifteen seconds to answer a foreground liveness check, avoiding unnecessary sync cycles.
- Identify Tot correctly in coordinator, persona and project-worker runtime context, without injecting the separate T3 app’s PR workflow.

## 0.10.1 - 2026-11-09

Published as [`v0.10.1`](https://github.com/hapwi/tot/releases/tag/v0.10.1) from `d5f5c77ba7118ce337cee3699745e85f7674c8d8` by [release workflow run 42693453547](https://github.com/hapwi/tot/actions/runs/42693453547). Release ID `439607856` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Let supported Codex OpenAI conversations continue tool work without waiting for detailed reasoning summaries to finish. Summary sections may arrive together or end early; model and reasoning-effort selections stay unchanged.

- Keep Codex personas on Tot’s scoped browser tools instead of inheriting external T3 plugin sessions. Preserve existing native history, shared sign-in, persona execution tools and the requesting device’s tab ownership.

- Unify the composer into one surface and show saved-message recovery as a compact inline status. Offer Retry send only after the connection returns.

- Keep ordinary message submission and model startup under the simple working indicator, without cycling through sending and waiting labels. Preserve thinking, connection recovery and uncertain-delivery feedback.

## 0.10.0 - 2026-11-07

Published as [`v0.10.0`](https://github.com/hapwi/tot/releases/tag/v0.10.0) from `4a335f0bbd135710955738b24f43fca3ec9f801e` by [release workflow run 42351891753](https://github.com/hapwi/tot/actions/runs/42351891753). Release ID `437416990` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Add optional built-in Tailscale hosting: Tot joins as its own persistent private device with an HTTPS address, local sign-in and recovery guidance. Preserve existing Serve connections and paired-device permissions; connecting devices continue to use Tailscale.

- Avoid repeated Codex WebSocket reconnect loops in Tot’s isolated main and background conversations by using HTTP streaming for the default OpenAI route. Move idle existing histories through a native fork that survives restart, preserving the selected model and app conversation; retain custom provider routes and in-flight work.
- Give Tot bounded, dated context from worker and persona outcomes on new messages and follow-ups. Relay persona progress during work, keep final replies separate, and preserve persona dispatch identity when acknowledgement is lost.
- Carry the scheduling request’s browser binding into persona routines and retain the exact device after request records expire. Explain missing bindings and sign-in or connection recovery with concrete next steps.
- Show received/waiting and provider reconnection states with elapsed time. Keep active chat status visible when a worker result arrives, and separate recovery guidance from technical diagnostics.
- Deliver composer images to persona threads, retain uploads whose acknowledgements were lost after storage, and avoid unnecessary decoding of bounded PNG/JPEG originals. Align Work Area controls with the closed conversation header.

- Automatically remove verified merged remote branches after Tot-owned worktree closeout, with durable retries and protection for active owners and dependent PRs. Allow main to fast-forward while preserving ignored local configuration, and check current handoff delivery instead of stale report copies.
- Show accepted Hapstack worker guidance delivery in Settings, and ask workers to name the workflow they actually applied. Keep registered worker branches intact for automatic cleanup.

- Keep conversation task-status labels from blanking the page when cleanup remains pending. Preserve task details, worker access and cleanup reasons with older hosts.

- Restore compact individual activity cards above the composer in a horizontally scrollable row, with entrance/exit motion and reduced-motion support. Keep conversation syncing in the composer only, while retaining connection errors and project controls.

## 0.9.13 - 2026-11-06

Published as [`v0.9.13`](https://github.com/hapwi/tot/releases/tag/v0.9.13) from `0a4dbc12852723809192891dce47a95ca9bf5957` by [release workflow run 42156528319](https://github.com/hapwi/tot/actions/runs/42156528319). Release ID `436066019` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Preserve an unfinished conversation sync across foreground events. Reprobe heartbeats whose deadlines elapsed during page suspension before disconnecting, while retaining dead-socket recovery and uncertain-send protection. Show connecting and syncing activity separately from connection loss. Physical iPhone acceptance remains pending.

- Keep the iPhone PWA composer in document coordinates during native keyboard focus scrolling, and retain visible bounds through keyboard dismissal instead of expanding the shell on blur. Physical iPhone acceptance remains pending.

## 0.9.12 - 2026-11-04

Published as [`v0.9.12`](https://github.com/hapwi/tot/releases/tag/v0.9.12) from `418b8797b309d42045fdf186d25661db5f86900a` by [release workflow run 41909109226](https://github.com/hapwi/tot/actions/runs/41909109226). Release ID `434431583` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Give the work area the conversation’s inset pane, border, background and rounded corners, including expanded mode. Align Mac traffic lights with the inset header controls and retain mobile edge-to-edge layout and browser corner clearance.
- Accept item-only screenshot pastes in native chat and retain the local preview when a completed upload loses its preview connection. Sending reuses the uploaded image.
- Remove the composer context label, pointer-focus outline and empty activity area. Keep a keyboard focus cue, compact attachment previews and measured activity clearance. Describe initial conversation connection and sync separately from reconnecting.


## 0.9.11 - 2026-11-03

Published as [`v0.9.11`](https://github.com/hapwi/tot/releases/tag/v0.9.11) from `32badce5441eca71779b85ed71068202202c6e28` by [release workflow run 41697988454](https://github.com/hapwi/tot/actions/runs/41697988454). Release ID `433094938` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Keep unfinished attachment bytes in conversation-scoped browser storage so interrupted uploads can recover after reload without reattachment. Preserve completed uploads when only preview lookup fails, with safe message retry retaining its original send identity.
- Send browser-grant renewals through the host's JSON boundary so expired authorization can reconnect instead of repeatedly failing with HTTP 400. Suppress CLI maintenance logs in pairing-grant JSON output so grant renewal can parse its credential.

- Keep independent same-turn requests bound to their own workers after another task was focused. Preserve shipment and remaining-work details in proactive replies, and recognize a verified release even when task status is unchanged.

- Align work-area header controls with the inset conversation header and restore saving image prompts from native attachment previews on connected desktop clients.

## 0.9.10 - 2026-11-03

Published as [`v0.9.10`](https://github.com/hapwi/tot/releases/tag/v0.9.10) from `24eb890db3be67cadba951e0ae59817a95ba2e4e` by [release workflow run 41686666911](https://github.com/hapwi/tot/actions/runs/41686666911). Release ID `433025635` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Match phone PWA header and safe-area colors to the conversation canvas in light and dark themes, including first paint.
- Use subtle neutral composer focus and compact image, reply and task previews. Bound attachment context independently of the growing draft and give working status an opaque dock so scrolling messages cannot show through it.

## 0.9.9 - 2026-11-03

Published as [`v0.9.9`](https://github.com/hapwi/tot/releases/tag/v0.9.9) from `979f801b08264b70a34d3fedd50fa19f63d3e6b5` by [release workflow run 41623916352](https://github.com/hapwi/tot/actions/runs/41623916352). Release ID `432581211` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Reshape chat into an inset conversation pane with a raised prompt and shallow model-control tray. Move working status outside the composer and replace task cards with a quiet activity line while retaining task access and stop controls.

## 0.9.8 - 2026-11-03

Published as [`v0.9.8`](https://github.com/hapwi/tot/releases/tag/v0.9.8) from `98fad1a41ae017c73bef88e72690a84104146a44` by [release workflow run 41618698784](https://github.com/hapwi/tot/actions/runs/41618698784). Release ID `432544018` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Refine the chat header, gather questions and approvals into a single composer tray, and unify settings fields, grouped rows and workbench tabs. Keep keyboard focus, touch actions and existing work controls available.

- Show image messages immediately with upload feedback and keep the composer available for the next draft. Upload new attachments directly to Tot Chat, retain failed images and drafts, and reconcile reconnects without duplicate sends.
- Simplify welcome, settings and work-area layouts with concise actions and less repeated copy. Keep connection errors, unavailable-action reasons, accessible labels and task details.

## 0.9.7 - 2026-11-03

Published as [`v0.9.7`](https://github.com/hapwi/tot/releases/tag/v0.9.7) from `ceeeace03655824dc09e4866d656fd885243c6df` by [release workflow run 41609909421](https://github.com/hapwi/tot/actions/runs/41609909421). Release ID `432483179` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Renew expired conversation browser access during reconnect without waiting for a reload or resending messages. Show persistent access failures separately from network reconnects while retaining pending messages.

- Recognize exact cleanup authorization from the accepted original request after a follow-up, while retaining native source, hold and ownership checks. This fixes a shared cleanup gate across projects, including Tot itself.

- Exact authorized worktree cleanup now survives blocked or interrupted calls and retries after workers finish, including explicit permission to discard local files. Cleanup also continues when PR refresh fails. Recognized nested handoff JSON/PNG evidence and metadata-verified Vite dependency caches are archived with byte verification before removal; unknown `.tot` files remain protected. Active work, holds and unrelated checkouts remain protected.
- Show live activity at the bottom of native worker threads, including thinking, tools, waiting and connection synchronization. Clear the indicator when the run ends without displaying private reasoning.

## 0.9.6 - 2026-11-03

Published as [`v0.9.6`](https://github.com/hapwi/tot/releases/tag/v0.9.6) from `ca0bbc7e3019dc338577dcfb89c40a6ab90a89f9` by [release workflow run 41575132792](https://github.com/hapwi/tot/actions/runs/41575132792). Release ID `432260891` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Keep desktop reconnect from restarting the previous backend while its update installer deliberately holds the service stopped. Resume normal startup recovery when installation finishes or restores the previous host.

## 0.9.5 - 2026-11-03

Published as [`v0.9.5`](https://github.com/hapwi/tot/releases/tag/v0.9.5) from `5643a4c101a66095210dab78b584c428b7f87e85` by [release workflow run 41574027144](https://github.com/hapwi/tot/actions/runs/41574027144). Release ID `432254888` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Allow backend update readiness checks to finish slow private-network inspection before rolling back, with a bounded startup deadline and unchanged release and conversation identity checks.
- Start the existing backend when reopening Tot after a reboot, preserving its bundled TypeScript service entry point in packaged desktop apps.

## 0.9.4 - 2026-11-03

Published as [`v0.9.4`](https://github.com/hapwi/tot/releases/tag/v0.9.4) from `820a64dac67f22b04010293c1fa33f5328f0ad17` by [release workflow run 41571061811](https://github.com/hapwi/tot/actions/runs/41571061811). Release ID `432237454` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Installation remains separate.

- Allow immediate follow-ups to wait safely for the preceding message receipt while Tot works. Preserve drafts on uncertain delivery and prevent duplicate submissions.
- Clarify live worker status and read-only follow-up routing in the work area, with a wrapping metadata footer for narrow panes.

- Prevent long malformed Markdown in worker cards from blocking summary parsing. Retain full result details and detect silent conversation sockets with periodic liveness checks without resending uncertain commands.

## 0.9.3 - 2026-11-03

Published as [`v0.9.3`](https://github.com/hapwi/tot/releases/tag/v0.9.3) from `b1d2e583b567f0ddb0597ca80b8712ddda48191f` by [release workflow run 41559225472, attempt 2](https://github.com/hapwi/tot/actions/runs/41559225472/attempts/2). Release ID `432154625` is Latest stable with ten verified assets for Linux x64 and Apple Silicon Mac, the installer and update feed. Both platforms passed packaging, asset verification and isolated startup. Attempt 1 stopped on transient Mac temporary-state cleanup after startup; its exact-source retry passed. Installation remains separate.

- Recover accepted private coordinator notifications whose terminal run was missed, so completed worker cards receive Tot’s assessment and conversational follow-up. Recovery reads the existing run without replaying writes and preserves nested work, stops and task ownership.

## 0.9.2 - 2026-11-03

Published as [`v0.9.2`](https://github.com/hapwi/tot/releases/tag/v0.9.2) from `b4aff10002e2cd897df07a4368836d7d0f2d7298` by [release workflow run 41557192546](https://github.com/hapwi/tot/actions/runs/41557192546). The release is marked Latest and carries ten verified assets for Linux x64 and Apple Silicon Mac, the installer and Linux update feed. Installation remains separate.

- Allow explicitly authorized exact-target cleanup of verified merged legacy worktrees, including local and ignored files. Preserve active workers, open PRs, explicit holds and changed branch heads; keep routine cleanup conservative.
- Keep mobile web dialogs within the keyboard and safe-area bounds, including project selection and app/plugin details. Enlarge project-picker touch controls, keep long folder lists scrollable and restore focus when dialogs close.


## 0.9.1 - 2026-11-02

Published as [`v0.9.1`](https://github.com/hapwi/tot/releases/tag/v0.9.1) from `ce67b4cdf7241bac78c878e7d9c5e56baf065df8` by [release workflow run 41537229244](https://github.com/hapwi/tot/actions/runs/41537229244). The release is marked Latest and carries ten assets for Linux x64 and Apple Silicon Mac, the installer and Linux update feed. Installation remains separate.

- Keep release preparation working as the published release history grows.

- Keep private worker-result reviews attached to their original tasks through nested verification, answer failed results once, and preserve stops during reply delivery.
- Use Tot’s styled, accessible select for grouped mobile settings navigation.

- Keep independent project requests attached to their selected owner during overlapping messages. Retain prepared assignments before dispatch so failed launches and later turns can continue without losing the request.
- Keep coordinated client updates behind the exact host update completion receipt and reject changed desktop offers. Show backend installation, readiness and restoration progress on the hosting desktop.
- Remove recovered provider retry notices from main chat while retaining active retries and genuine failures. Reconnecting never replays uncertain commands.

## 0.9.0 - 2026-11-02

Published as [`v0.9.0`](https://github.com/hapwi/tot/releases/tag/v0.9.0) from `de26d25efaa4c2949192b17ef07346a5cb4ef846` by [release workflow run 41524767684](https://github.com/hapwi/tot/actions/runs/41524767684). The release is marked Latest and carries ten assets for Linux x64 and Apple Silicon Mac, the installer and Linux update feed. Installation remains separate.

- Show persona activity as soon as preparation starts and carry native worker start times into activity cards, including same-status stream updates.

- Reconcile completed workers' check evidence from actual native command results without rerunning passing checks or discarding earlier handoffs. Show matched command IDs and unresolved check results with reporting receipts.
- Preserve ignored handoff metadata in a private archive before removing an otherwise eligible merged checkout. Retain other ignored files and unique work.
- Support explicitly authorized remote branch cleanup after native checkout and local branch removal, with verified merge, dependency and expected-head checks.
- Restore shared MCP connection setup and exact conversation access controls in Apps & connections. Extend shared tool eligibility to the existing Cursor, Pi, Muse and ACP transports while rejecting stale sessions and disabled providers. Native plugins and accounts remain provider-specific.

- Continue interrupted project work with natural requests such as “Continue this, please” or “Resume”. Follow the backend’s verified update restart in the existing worker thread before checking interrupted state; preserve deliberate stops, task holds and retry identities.


- Show coded Node installer errors and timeout causes instead of the Node version footer. Retain failed backend installer output in private desktop diagnostics for investigation across retries and restarts.

- Replace clipped mobile Settings tabs with a grouped section picker. Keep navigation and Close visible while content scrolls, respect safe areas and the keyboard viewport, and retain the desktop sidebar.

## 0.8.4 - 2026-11-02

Published as [`v0.8.4`](https://github.com/hapwi/tot/releases/tag/v0.8.4) from `c754d99a939016589e391d7bd31c37e1ddb07745` by [release workflow run 41504333945](https://github.com/hapwi/tot/actions/runs/41504333945). The release is marked Latest and carries ten assets for Linux x64 and Apple Silicon Mac, the installer and Linux update feed. Installation remains separate.

- Detect project PR conflicts from native snapshots when live GitHub status is unavailable. Continue current owned, unfinished work after result updates, retain promised follow-through, and preserve holds, stops, pending questions and merge approvals.
- Highlight the composer with a dotted drop outline and “Drop file or image here” when dragging files or images into chat.
- Show uncached Tot worker history through the authenticated bounded HTTP path while its live connection opens, preserving synchronization, paging and reconnect behavior.
- Clear confirmed answer notices automatically after three seconds. Keep delivery errors and refresh warnings visible, and use compact needs-input option rows with clear multi-select guidance and collapsed question previews.
- Load routine history with the routine list so opening History needs no extra request. Refresh open outcomes with status, bound failed reads, and retain saved data on errors. Show “Run finished” rather than implying the routine achieved its goal; retain persona outcomes for History and distinguish pending chat delivery and empty replies from success.
- Keep provider reconnect attempts and recovered retries out of chat work failures. Reconcile matching stale retry errors on replay, preserve terminal failures, and show stopped retries as stopped. Recovery retains accepted actions without resending messages.

- Restore each desktop instance's local Browser for user actions, Tot and personas, including Mac clients connected to a Linux backend. Keep request-bound device identity, remove the streamed-viewer takeover flow from desktop browsing, and interrupt automation observations when local human input intervenes. Device-scoped tab discovery and authorized closing never fall back to another computer.
- Retry verified project closeout after partial worktree or branch cleanup failures. Preserve exact ownership, protect unrelated repositories and held work, and start new work in fresh threads. Synchronize the main checkout by guarded fetch and fast-forward, retaining concrete blockers for active, dirty or diverged checkouts.

## 0.8.3 - 2026-11-02

Published as [`v0.8.3`](https://github.com/hapwi/tot/releases/tag/v0.8.3) from `77d1bb5f0a46e578705e4c952aa402a02aebb882` by [release workflow run 41441025228](https://github.com/hapwi/tot/actions/runs/41441025228). The release is marked Latest and carries ten assets for Linux x64 and Apple Silicon Mac, the installer and Linux update feed. Installation remains separate.

- Refresh offered desktop updates as new releases appear, select the newest published eligible version, and let explicit checks bypass cached host metadata. Show missed release notes by version in descending order with a fallback for missing notes and the correct stable or alpha label.

## 0.8.2 - 2026-11-02

Published as [`v0.8.2`](https://github.com/hapwi/tot/releases/tag/v0.8.2) from `2552f326263e887795d622b8cfe89652fa646c69` by [release workflow run 41437820317](https://github.com/hapwi/tot/actions/runs/41437820317). The release is marked Latest and carries ten assets: the Linux x64 AppImage, ZIP, manifest and checksums, the Apple Silicon Mac ZIP, block map, manifest and checksums, `install.sh` and `latest-linux.yml`. Installation remains separate.

- Keep prepared worker corrections reportable under their accepted task, and verify Tot-owned command evidence through Tot's authenticated backend instead of requiring external T3 read pairing. Retain exact-run exit checks, stop gates and native-grant cache invalidation.

- Give project workers an explicit handoff JSON shape, allowed check results and proof-reference rules over HTTP and MCP, so they can report results without guessing fields or fabricating evidence. Keep task-scoped proof and native check verification strict.

## 0.8.1 - 2026-11-02

Published as [`v0.8.1`](https://github.com/hapwi/tot/releases/tag/v0.8.1) from `f1c0230ed1a3d7b6f8aebd18f37562397a0e107e` by [release workflow run 41434064046](https://github.com/hapwi/tot/actions/runs/41434064046). The release is marked Latest and carries ten assets: the Linux x64 AppImage, ZIP, manifest and checksums, the Apple Silicon Mac ZIP, block map, manifest and checksums, `install.sh` and `latest-linux.yml`. Installation remains separate.

- Keep browser and other native tools connected across turns in Tot, personas and project workers. Reuse the original authorized tool credential behind Tot's gateway instead of revoking it during a provider reattachment; explicit revocation and access changes still apply.

- Recover Tot's coordinator connection when Orchestrator V2 turns a late follow-up into its own run. Retain the same request and task references instead of rejecting the valid transition, disconnecting replay and blocking task actions or new project workers.
- Stop Settings from reporting that an already paired device is unapproved when it reads Projects. Apply the same existing read permission to task details, result previews and plugin details for both paired app and browser clients.

## 0.8.0 - 2026-11-02

Published as [`v0.8.0`](https://github.com/hapwi/tot/releases/tag/v0.8.0) from `e0ee784b32baa3dd61d5eab6fcaec579c62f2c64` by [release workflow run 41429780684](https://github.com/hapwi/tot/actions/runs/41429780684). The release is marked Latest and carries ten assets: the Linux x64 AppImage, ZIP, manifest and checksums, the Apple Silicon Mac ZIP, block map, manifest and checksums, `install.sh` and `latest-linux.yml`. Installation remains separate.

- Keep Tot's project tools working when you send a follow-up while an earlier reply is still waiting on delegated work. Updates for the earlier reply no longer take the conversation away from the new one, so starting project work, opening a PR or resuming a build is no longer refused with "The Tot Chat source is no longer the exact active environment/thread/run."
- Explicitly close out a selected task from chat: remove its task records and task-owned reports, delete its idle exclusively owned Tot worker threads, and start later work in a fresh task and thread. Closing abandoned work does not record delivery, acceptance or shipment. Active work, stops, holds, pending decisions, shared threads, external workers and outstanding shipment cleanup prevent closure. Shared conversation, files, worktrees and shipment facts remain. Native event journals and provider transcripts are retained; close-out is not secure erasure.
- Show accepted project work above the composer without waiting for the agent inventory refresh or a run ID. Worker dispatch and activity updates now reach the card subscription directly. Elapsed time uses the reported run start, never card appearance or dispatch time, and other projects keep their own cards.
- Let Tot clear old tasks when you ask it to clean up the Tasks bar. Stopped, held and unresolved tasks are dismissed from the bar without being marked complete; their workers, holds and results are kept, running work is never hidden, and new work on a dismissed task brings it back.
- Share new desktop Browser tabs and browser automation through the Tot host, matching web clients. Preserve legacy device tabs and logins. Ignore stale browser inventory after disconnect so closed tabs do not reappear during reconnect.

## 0.7.0 - 2026-11-02

Published as [`v0.7.0`](https://github.com/hapwi/tot/releases/tag/v0.7.0) from `14e1df2c0cb21908c2601d0b726d2a65d20eb258` by [release workflow run 41421450771](https://github.com/hapwi/tot/actions/runs/41421450771). The release is marked Latest and carries ten assets: the Linux x64 AppImage, ZIP, manifest and checksums, the Apple Silicon Mac ZIP, block map, manifest and checksums, `install.sh` and `latest-linux.yml`. Installation remains separate.

- Keep trusted devices paired until explicitly revoked. Valid existing pairings retain their credentials and permissions when the host upgrades; expired or revoked access stays rejected. Show trust status instead of an Until date, and present Unpair device with a clear confirmation dialog.

- Show a task as Stopped when its worker run was cancelled or interrupted, instead of leaving it on "Checking result" for a result that never comes.
- Tell Tot that repository limits on subagents never block its own project threads, so a requested change starts a project thread instead of being refused.
- Tell Tot that global, workspace and repository instruction files guide its project workers, not Tot itself, so a personal "only use subagents when asked" rule no longer makes it ask permission before starting a project thread.
- Work in project folders that are not Git repositories, or have no commits yet, directly in the folder instead of failing to create a worktree.
- Keep the Mac app's header buttons in the same place when the work area opens or closes.
- Keep the browser in the Mac app's work area when the window is narrow, instead of hiding it as if on a phone.
- Show search in work area pickers only for long lists, and center each choice in its row.
- Center the search icon in the Settings sidebar search field.

## 0.6.0 - 2026-11-02

Published as [`v0.6.0`](https://github.com/hapwi/tot/releases/tag/v0.6.0) from `7f492df3966d2561677e48dc12e0eb6014289c54` by [release workflow run 41411590175](https://github.com/hapwi/tot/actions/runs/41411590175). The release is marked Latest and carries ten assets: the Linux x64 AppImage, ZIP, manifest and checksums, the Apple Silicon Mac ZIP, block map, manifest and checksums, `install.sh` and `latest-linux.yml`. Installation remains separate.

- Stop showing finished work as Working. When a worker's final event was lost (for example after a disconnected stream) and its task's own record had already closed, the worker stayed marked running and the task kept spinning in the task list indefinitely. Tot now checks such workers' actual run status in the background and records only a finished status, without waking or delivering anything.

- Run independent background and request work concurrently instead of one call after another: refreshing from T3 discovers the primary and remote computers together; Apps & connections starts provider listings and their flag checks at once; app tool calls, task check verification, task resumption, the update pause, thread-title search across projects and the work area's thread worktrees each read in parallel; and saving a draft prepares images and files together while the QR scanner loads its decoder as the camera starts.

- Update this app and its hosting computer together. On a client computer with chat and control, Settings → Updates offers Update everything when both are behind: the host updates first (pausing and resuming its work), then this app downloads, installs and restarts. The plan continues across the reload a host update causes, stops before changing this app if the host update fails, and is never offered on the hosting computer, whose app update already updates its backend.

- Show Worker computers in Settings → Projects. The settings existed but were never displayed, while messages pointed to them; those messages and the docs now name the current pages (Projects, and Host & devices for pairing).

- Show why the backend installer failed instead of a generic message: a timeout, too much output, or the installer's last output line (with private paths removed) now appears in the update error.

- Accept long worker progress reports and handoffs instead of rejecting them: over-long summaries, notes and lists are shortened to their limits, so a worker no longer spends another turn retrying before Tot hears from it. Check commands, evidence IDs and proof references stay exact.

- Refine controls inside Settings: search settings from the sidebar (Enter opens the first match); choose the theme from Light, Dark and System preview tiles; pair devices with a segmented Access control and a tidier option for a separate web client; see remote projects labelled with their location; find provider maintenance in one card under a standard section header; read Apps & connections errors as an alert; and see the release channel on the app's version row.

- Stop project work from waiting behind a busy checkout, and keep the project checkout free. New writing work now starts in its own worktree branched from committed HEAD (the project's setup script, when defined, prepares it), so nothing parks behind a note that relied on Tot remembering to resume it. Asking for the project checkout itself is still honored, and moves to a worktree if that checkout is busy. Research, review and investigation can be marked read-only: they run in the project checkout beside every writer, need no worktree, and never wait for or block writers. Tot's task list now shows each task's workers with their checkout or worktree branch, so related follow-ups go to the right owner while several worktrees run in parallel. Follow-ups to an existing writer still stay in that writer's checkout.

- Refresh the composer's run settings panel: a header names the model and provider, model options sit under clear labels with a quiet segmented control, access modes show full descriptions with a check on the chosen one, and Hapstack explains what it does.

- Show how long a project has been working on its activity pill above the composer, as a quiet running time (42s, 12m, 1h 5m) in place of the pulsing dot. A pill grouping several threads times from the earliest one still running; a project waiting on you keeps its attention dot.

- Scan the pairing QR code in the iPhone app's welcome and Connection screens, using the system camera scanner; a valid code connects at once, and camera access is requested only when scanning.

- Pair devices with a QR code. Settings → Host & devices → Pair device shows the pairing link as a QR code beside the link, and the pairing screen and Add host form can scan one with the camera (the platform barcode reader where available, otherwise a bundled decoder). A scanned code is checked as a Tot pairing link before it fills the form; the camera stops when the scanner closes. The Mac app declares camera use for this.

- Refresh Tot's interface as one design system. Settings gain a titled header with a short description on every page, and the same section and card layout on all eleven pages; duplicate page headings, loose paragraphs and ad-hoc cards are gone, and the release channel now reads Stable. Conversation cards (worker results, inline outcomes, catch-up, pull requests, releases, goals, subagent runs, queued and pending requests, status pills and browser references) share one card surface with tinted status chips. Dialogs, menus, popovers and tooltips share layered elevation, and onboarding uses one centred layout: the welcome steps (including connect and reconnect), the device pairing screen and saved hosts share the same header and card, with suggestion tiles once Tot is ready. Connection-lost notices in the conversation and in worker threads show a clear Retry or Reconnect button.

## 0.5.3 - 2026-11-02

Published as [`v0.5.3`](https://github.com/hapwi/tot/releases/tag/v0.5.3) from `abdf8679bb5728bc3a5fc12e04bdf390b6ee4874`.

- Recognize a stopped Linux backend that exits with status 130 during an update pause, while still rejecting running or differently failed services.

## 0.5.2 - 2026-11-02

Published as [`v0.5.2`](https://github.com/hapwi/tot/releases/tag/v0.5.2) from `6d3f3afb48798cee748b05b129d6ce6a4d70579e`. Installation remains separate. iPhone retains its independent development build.

- Retain an unpublished release candidate's version across failed attempts. Explicit publication can build and verify both platforms before creating the final tag, record each source attempt, and replace only unpublished draft assets. Public tags and published versions remain immutable.

- Initialize the backend startup Path service before constructing the safe-update hold. The isolated packaged startup gate catches this failure before publication.

- Show saved read-only history when reopening running Work threads while their live connection attaches. Cache active conversations in bounded batches, keep cache reads off the connection path, and preserve exact thread identity, ordering and connection errors.

- Recheck native checkout ownership before queueing project work. Release idle workers with historical run references or missing reservations, and verify retired owners across replacement worktrees. Preserve active writers, pending input, holds and existing work history.

- Remove a saved prompt after successfully placing it in the composer. Persist restored text before removal, retain the saved entry on failure, and protect existing task context and files still being read. Saving the draft again adds it back to the shared list.

- Load saved provider settings without waiting for native readiness probes, fetch the app catalog only when Browse opens, and show retryable persona loading errors. List Codex’s already-connected runtime apps from the selected profile without re-adding them or copying credentials.
- Keep pasted-image previews local through upload, accept image paste without Web Crypto, and avoid reading image bytes for ordinary single-image pastes. Preserve original uploads and retry behavior.
- Rename the Settings page to Personas and group navigation under Personal, Workspace, Integrations and System, preserving existing page identifiers and forwarding tab orientation for keyboard navigation.

- Send a single-select question immediately when its option is chosen, advancing through multi-question flows without a separate Send step. Keep explicit submission for multi-select and typed answers. Send question-card answers without waiting for unrelated question polling. Show confirmation as soon as the native answer receipt arrives, refresh other questions in the background, and retain drafts and delivery safeguards on errors or uncertain responses.

- Restore Tot's natural acknowledgement before worker dispatch and worktree preparation. Stream and retain Codex commentary while keeping worker delivery receipts, failure reporting and duplicate-final suppression separate from preparation intent.

- Restore public persona replies, background summaries and proof-message text to native history, including facts recorded before the host update. Keep persona attribution, chronological replies across steering messages and gap-aware history recovery after reconnect. Replayed facts reuse their original message IDs without creating or dispatching work. Requires the matching host correction; development iPhone build 53 does not update the host.
- Pause active Tot work durably during host/backend updates, hold execution until activation is verified, and resume the same requests through native restart continuations. Preserve user stops, manual holds, pending decisions and rollback state.
- Show accepted Play actions immediately while agent inventory refreshes in the background. Resume project threads with an atomic exact-run command, without a preliminary history read or duplicate concurrent sends.

## 0.5.1 - Unpublished candidate

The tagged candidate `29796832832366a6678e6b09cc8727fc0c21e075` built and passed asset verification, but both isolated backend startup checks failed in [workflow 41401807119](https://github.com/hapwi/tot/actions/runs/41401807119). Publication was skipped. Its tag and unpublished draft retain their original identities; the combined fixes continue in 0.5.2.

## 0.5.0 - 2026-11-02

Published [v0.5.0](https://github.com/hapwi/tot/releases/tag/v0.5.0) from `7b01400ab876f0d7150941c0c7b67d0ce1267d9e` through release preparation PR #299, including PRs #296, #297 and #298. Publication at `2026-11-02T04:28:06Z` is verified by [release workflow 41388252014](https://github.com/hapwi/tot/actions/runs/41388252014), with the release marked Latest. Linux x64 and Apple Silicon Mac packages passed asset verification and isolated host/backend startup. Uploaded metadata, source identities, archive/AppImage/blockmap digest records, checksums and the stable Linux feed were verified after publication. Installation remains separate. iPhone keeps its independent development version and build sequence. iCloud authentication and real plugin service access were not verified.

- Let Tot and Act As personas list and close Tot Desktop browser tabs on the requesting computer, including each other's tabs, on an explicit user request. Use expiring tab references, omit page and account contents, and preserve active user input, busy automation, beforeunload protection and browser sign-ins. Web host tabs remain outside this device-only capability.

- Align Tot's working pill with project activity pills above the composer at the same visual height, preserving their labels, indicators and controls.

- Show provider-owned plugin setup and recovery in Apps & connections, including iCloud Calendar's Apple app-specific-password requirements. Queue Codex tool refresh in the existing conversation for its next turn, with explicit unsupported-provider and backend errors. Keep installation separate from verified service access and bound loading with retry. End the Add action after native installation confirmation instead of waiting for optional catalog metadata. Withhold native app-server errors that may contain credentials.

## 0.1.0 - 2026-11-02

Published [v0.1.0](https://github.com/hapwi/tot/releases/tag/v0.1.0) from `2f0afbb825f3178e879827282561d628c32423ad` through PRs #293 and #294. Publication at `2026-11-02T01:47:50Z` is verified by [release workflow 41373971704](https://github.com/hapwi/tot/actions/runs/41373971704), with the release marked Latest. Linux and Mac packages passed asset verification and isolated host/backend startup; fresh Mac setup and reopening retained the same instance. Uploaded metadata, source identities, archive/AppImage/blockmap digest records and the stable feed were verified after publication. Installation remains separate. iPhone keeps its independent development version and build sequence.

- Normalize the host program path before preparing its backend launcher, so macOS setup through a symlink keeps the same launcher when the host starts. Keep iPhone development versions and build numbers independent of desktop releases.

- Begin stable releases at 0.1.0. Select stable updates ahead of historical alpha builds, retain exact-version verification and move Linux updates to the stable feed. Existing alpha clients require a one-time stable installation or a separately authorized compatibility update.

- Restore Tot browser tools for saved personas whose threads are recorded as user-created by the backend. Verify ownership through the host’s exact persona registration while preserving project, provider-session and device checks.

- Make Act As persona onboarding visually distinct, with setup replies and a saved-persona action. Publish persona changes to connected pickers immediately, preserve refreshes that arrive during a fetch and clear cached personas when switching hosts. Keep one continuing thread per persona, let Tot read and ask follow-up questions there, and suggest focused personas for recurring jobs after user opt-in. Give persona threads their own browser tools and tabs on the requesting device, preserving sign-ins, per-request device identity and existing approval boundaries.

- Add and manage provider apps directly from Apps & connections without an extra review form or checkbox. Show progress on the selected app, keep its details open, refresh observed installation state and surface catalog errors. Refresh reads fresh provider state. Provider sign-in and native permissions still apply.

- Open ordinary reply notifications in Tot’s main conversation, jumping to the matching reply when it is loaded. Keep task results and pending decisions attached to their own views.

- Add native iPhone alerts for replies, finished project work and decisions, with exact task and request navigation. Keep alerts private, honor revoked devices and foreground activity, and retain bounded retries for temporary Apple delivery failures. Apple push requires a matching signed app and host configuration.
- Restore a protected reading copy of the iPhone conversation and recent tasks before reconnect completes. Keep cached decisions unavailable, verify the host before sending, and show actionable network, access and host errors with retry and last-sync details.
- Add editable everyday workflows for planning, meeting preparation, email triage, document review and research. Share prepared prompts between devices, show the provider’s installed connections on iPhone, and check actual service access before use. External actions still need authorization.
- Preserve failed progress deliveries for retry, prevent suppressed progress from blocking later updates, and keep detailed project guidance available without exceeding Tot’s compact instruction limit. Handle worker stops without an existing stop receipt.

- Keep native iOS worker completion cards and summaries at their own chronological position in live updates and restored history. Preserve the existing glass design and reading anchor, remove generated quote prefixes from result details, theme genuine quotes and links for light/dark contrast, avoid repeating the preview when details are open, retain exact-task reply/thread/details actions, and avoid duplicate task cards and internal tool rows.

- Keep iPhone chat anchored through keyboard, composer and activity changes, preserve a scrolled-up reading position, and keep short sent bubbles compact through acknowledgement. Add compact native thread/result cards only for inspectable outcomes, keep active work in the dock, recover Tot's working pill after further activity, and retain exact worker environments. Give saved-host reconnects a dedicated recovery screen and protect the full app-switcher preview with one private Tot cover while retaining pairing and drafts. Float a single bottom row for browser address/search and navigation over the website, respecting the top safe area in normal mode and filling the screen only in full-screen mode. Prevent sideways bounce on fitting pages while preserving horizontal scrolling for wider content. Keep full-screen and close at the top right in both modes, remove the info button, and retain search, navigation and exit.

- Preserve WebKit’s platform-default mobile user-agent application name in the iPhone browser. The browser retains its native engine identity, device-width viewport and full-screen floating controls.

- Add a native iOS 27 Tot client with secure host pairing, the continuing conversation and live activity, history, tasks, workers, attachments and permission decisions. Native navigation uses Liquid Glass and follows system appearance and accessibility preferences. Revoked access opens re-pairing directly; saved drafts stay hidden until the host confirms the connection. Indexed activity and background decoding keep editing separate from transcript work. The composer preserves focus and subsequent drafts on send, supports screenshot/file transfers and image paste, wraps long text within a bounded native editor, and uses glass project activity cards above it. Settings open in native sections with toggles. A full-screen WebKit browser provides Brave search, compact top glass navigation and persistent website sessions without sharing Tot credentials. Streamed Markdown uses the pinned native EnrichedMarkdown core SDK. Internal tool and reasoning rows stay out of the main transcript, matching desktop; real replies, progress messages and approvals remain. Sending displays the exact user message immediately and releases the delivery indicator on the host receipt.

- Render assistant image attachments from their native message record, including image-only replies and attachments arriving after an activity update. Show readable, expandable inline previews for generated graphics while preserving small user-upload thumbnails.

- Accept genuine mobile feedback from the exact native Tot turn when preparing a worker brief, and recognize server-delivered question answers only through their resolved request and original provider turn. Related follow-ups can keep their verified owner without bypassing stops, task scope, or source checks. Worker reporting resolves its accepted thread from the brief’s capability instead of asking the user for internal IDs.

- Render opened work-area conversations with normal collapsed command/tool history rather than the main chat’s compact activity filter. Align their footer with the message column, remove the floating-header gap, and show synchronization in the fixed header without shifting messages.

- Keep the activity row above the composer at a stable height so showing or dismissing “Tot is working” does not shift the conversation or change the latest message's clearance above the composer.

- Expose exact task and status revisions in Tot's task reads, add an explicit read action, and give actionable retry guidance when a revision is missing or stale. Closing a stopped task no longer requires guessing its revision; concurrent changes and live workers remain protected.

- Distinguish Pause from Stop working: Pause keeps the project chip and Play control above the composer; Stop removes that chip while preserving the task and its history. Neither control marks unfinished work complete, and genuinely running work and pending questions remain visible.

- Open worker threads from already-loaded task and agent metadata without an extra detail lookup. Warm task and activity links before opening and prepare the first two conversations when their task details or thread popover is visible. Keep a bounded persistent cache of settled messages and replay cursors, and show cached history while native updates synchronize.

- Recognize the Mac browser's available asynchronous Keychain provider when legacy encryption reports unavailable. Preserve the protected-storage requirement and surface the actual desktop page-opening error to Tot without disconnecting its browser channel or replaying the open.

- Use one composer when viewing a worker in the work area. Reply attaches its quote and exact task to Tot's normal composer, including the floating browser composer, instead of showing a second mini-composer inside the worker. Earlier thread drafts are recovered there on the next Reply.

- Forward the desktop browser's authenticated WebSocket through the development interface so Dev Tot can open and control its in-app browser instead of reporting the computer as disconnected.

- Open Tot-owned worker conversations with the same native live timeline as the main chat. Warm bounded snapshots before opening, reuse cached history when switching, and replace the five-second activity-reader polling with cursor-based updates. Agent-sent messages fold into a one-line attributed preview with full content, copying and source-conversation navigation on expansion. Type follow-ups in the opened thread and send them through Tot with the selected task and quoted-message context; drafts and uncertain delivery remain recoverable.

- Preserve promised post-worker actions, such as opening the combined preview, until the exact coordinator turn succeeds. Failed or interrupted turns and restarts retain the saved steps; a successful older turn cannot consume a newer promise or release a hold.

- Give compact conversation task pills current outcome names and icon-only states, including a working spinner. Preserve full titles and state labels for tooltips and assistive technology, repair clipped legacy titles from their own accepted labels, and request a specific outcome label when starting new work.

- Show Tot's live agent cursor and click feedback in desktop and streamed browsers using the native pointer channel. Movement follows real action targets, scales with the streamed viewport, stays fixed while the page scrolls and yields during human input; reduced motion is respected.

- Keep completed shipment receipts valid after a settled, successful cleanup follow-up. Retry registered delivery verification in Tot's closeout service without another model turn or user review, while preserving active work, pending input, incomplete history and genuine verification failures.

- Keep one canonical integration owner across follow-up messages and replacement workers, rather than treating each message as a conflicting owner. Native-confirmed settled or archived idle threads release historical scope reservations; unregistered settled threads cannot receive new project changes. Active writers, queues, decisions and task holds remain protected, and replacement guidance retains the original unfinished task.

- Provider updates remain inside Tot's own backend. Native Claude update checks follow its installer release channel rather than npm's independently published latest version, and post-update verification clears cached discovery for accounts sharing the updated provider. Update messages identify Tot and explain an unchanged installation without directing users to T3 Code.

- Recognize worktrees based on intermediate commits inside a squash-merged release. Tot verifies the hosting provider's merged PR source history and published merge commit before cleanup, and discovers finished recorded worktrees even when their own threads never opened a PR. Unique commits and unpublished or unrelated delivery remain protected.

- Automatically close Tot-owned worktrees after a verified PR merge and finished owners, using the existing PR refresh. Preserve holds, active work and unique files, retain exact cleanup receipts across restarts, and allow routine cleanup across follow-up messages without asking the user to repeat their approval. Squash-merged work can close out after newer commits land on main.

- Preserve the managed-worktree cleanup capability in the public environment descriptor so installed Tot can discover and use the guarded cleanup operation.

- Tot can remove an exact clean, delivered managed worktree through its own cleanup tool, release its completed idle thread bindings and remove the local branch. It reuses the native cleanup guards rather than treating every thread binding as a permanent blocker. Active work, changed or private files, unverified delivery and unrelated checkouts remain protected; unsupported backends never fall back to a global sweep.

- Tot's Codex conversation publishes the final reply without also showing the preliminary acknowledgement, preventing two near-identical updates for one request. Native project workers and private research threads retain their normal commentary.

- Hovering over Show/Hide composer keeps the floating composer visible; its help text no longer opens a page overlay. Selecting a thread from its activity popover closes the popover as the thread opens in the work area.

- Overlapping project changes now queue in the shared checkout instead of automatically creating worktrees and promising a merge and removal that Tot cannot guarantee. Completed changes stay together for review. Queued launches retain their original request and follow-up steps across the writer's completion; a finished worker does not authorize merging.

- The "Needs your answer" card is redesigned to be compact. A one-line header shows the project and question, with arrows when several are waiting. Choices are tidy rows with number keys (press 1–9 to pick). The checkbox and big text box are gone: one rounded field sits next to Send, reading "Type your own answer", or "Add a note" once you've picked a choice, and the note is sent with it. Enter sends.
- A follow-up that was waiting for another thread is now delivered when that thread finishes. Before, Tot's own check rejected it with "prepare a task contract" and the change never started.
- Several threads can work in one project at once. A follow-up to an existing thread, such as a read-only investigation, now starts right away even while another thread is changing the same checkout, instead of queuing until that thread finishes. The thread is told another one is working there so it leaves those files alone.
- Merging a task's pull request marks the task done ("Merged") in the Tasks bar, unless a thread is still working on it, it needs your input or it's on hold. A task with another pull request still open stays open.
- The Tasks bar follows what's actually happening. A task whose thread finished and whose result is in the chat now shows Done, instead of sitting on "Waiting for review" until you sign off. A correction starts new work as usual. Runs that fail, stop or need input still show that.
- Telling Tot a result worked ("perfect, it worked") now closes that task in the same reply, instead of Tot answering "you're welcome" and leaving it open until you ask.
- When a provider's connection drops mid-reply and it retries, the chat shows a quiet "Reconnecting 3/5…" step instead of a red "stream disconnected" error, and the step disappears once the reply recovers. Only a retry that gives up still shows as an error.
- Tot's host stopped its last idle writes: the desktop updater's heartbeat, project details that blinked out each minute while the backend refreshed them, and pull request cards rewritten every minute just to bump their read time. The host now saves only real changes.
- Tot replies once per message instead of announcing what it's about to do and then saying it again.
- Tot's host does almost nothing while idle. Its recovery checks now run only when something has changed, with a 30-second safety check, instead of every 5 seconds.
- Tot's queue of worker updates moved into its own indexed table. Finding what's due is a quick lookup instead of reading thousands of saved settings (about 38× faster on current data). Every update now ends in a final state: stopping or cancelling a task cancels its updates, old ones become history, and settled ones are cleared after a week so the queue can't pile up again. Existing updates move over automatically on first start.
- Tot's host stops reviving worker results that can no longer be delivered, such as day-old results or ones from an earlier conversation. These were being retired and revived on every pass, which kept the host busy.
- A follow-up that waited for another thread to finish working in the same project is now delivered when that thread finishes. Before, Tot's own safety check refused it and the follow-up was dropped.
- Images send faster. Each image starts uploading to the chat as soon as you attach it, so pressing send no longer waits for a whole upload to begin.
- Task names read like tasks. Titles drop chat phrasing ("okay can you have Claude…"), asides and trailing clauses, cut at a word, and the task chip above Tot's replies is a compact pill with an icon and status.
- Tot's host does less work while a request is open. Recovering open requests no longer rescans the whole task history for each one.
- New project threads get short titles from Tot's task label or the brief's goal, instead of the first sentence of your message.
- When Tot picks a provider for project work, that thread now actually uses it. Tot's choice was being replaced by its own conversation model, so asking for Claude started Codex. Project threads with no choice now use your project-work default (for example GPT-6.1 Sol on high), not Tot's own model.
- Tot's host no longer runs hot. Hundreds of worker updates that could never be delivered stayed queued forever, so the host re-checked them every few seconds and rebuilt the task list back to back, which delayed every request by up to several seconds. Those updates now settle, retries back off when nothing changes, and the task list rebuilds at a pace the host can keep up with. This also fixes slow photo sends and other lag.
- The desktop app no longer flashes "Connecting to Tot" while connected. It now waits for several missed checks in a row before treating the host as unreachable.
- Asking a specific provider for project work ("ask Claude to fix the UI") now starts that provider's thread even when Tot doesn't pick a model itself, instead of quietly using Tot's own. A task can run several threads at once, and a task can retain several worker threads. Overlapping writers now queue in the shared checkout as described above.
- Changing the annotation theme in the desktop browser no longer throws an error before the theme applies, and Settings → Projects no longer fails when a connected computer lists a project without a folder path.
- Act As: personas are bots inside Tot, each with one job, saved as standard SKILL.md skills in Tot's own folder so only Tot uses them. Type /actas and Tot walks you through making one, shows the full draft and saves it once you approve. Each persona is its own bot: a private thread opened with its skill and re-briefed when you edit it. A /command message goes straight to that thread, and its reply is posted in your conversation under a quiet \"Response from …\" header while a \"… is working\" card shows above the composer. Asking in plain words for something in a persona's job lets Tot pass it along, and Tot can read any persona's thread. Personas know they can use the browser with your sign-ins. A routine can belong to a persona: it runs in that persona's thread on schedule, its reply arrives under the persona's name, and Settings → Routines shows which persona runs it. Typing / suggests personas above the composer, and a picked persona shows as a chip before you send. Settings → Act As lists personas and edits them by hand: name, /command, a Hugeicons icon and color or a photo, description and instructions.
- In the expanded work area, the composer no longer folds away or flickers while Tot works. It stays open or hidden the way you left it as Tot opens and switches pages, and resets only when the work area stops covering the chat.
- Scrolling and moving the mouse in the host browser no longer lag after you take control. Trackpad scrolling is sent once per frame instead of as a flood of tiny events that queued up on the host.
- Routines have a new look. Each card shows its schedule in plain words ("Weekdays · 9:00 AM"), when it runs next, its last result and a history of runs, with a switch to turn it on or off. You can delete a routine from its card, and the list refreshes on its own as routines run.
- Providers in Settings are now cards with each provider's icon, version, sign-in status and an on/off switch, with Apps & connections, Update and Settings one click away.
- Apps & connections looks cleaner: logos fill their tiles, each row shows the developer and description, and a plugin's page opens instantly with its logo and summary while the rest loads. Opening the same plugin again is immediate.
- Routines in Settings match the other pages, and an empty list offers ready-made routines that drop into the composer. Tot offers to set up a routine when you describe something that recurs.
- Adding a project opens a folder browser. It shows which computer you are adding from, lists folders with repositories marked, and works from any of your devices, not only the host's desktop app. Project rows show their icons and short paths, and a startup hiccup no longer leaves "fetch failed" on screen after it recovers.
- Codex plugins come from Codex's own catalog: every app has its real name, description and logo, featured apps come first, and the Installed count matches the Codex app. Click any plugin to open its page with starter prompts, what it includes and its details, and install it from there.
- Work-area tabs and the add button now look exactly like the header buttons.
- The While you were away card is easier to scan: a one-line summary in its header, and each task with its project's icon, a status badge, a one-line title and its project and status underneath.
- Handing work to a project thread takes one step instead of three. Tot names the project and writes the brief in the same call, so work starts sooner.
- The task list keeps up. A task shows Waiting for review as soon as its result card appears, instead of sitting on Checking result until Tot formally assessed it.
- Tot wastes far fewer background turns. Progress updates from project threads wake Tot at most once every five minutes per task, or never when progress updates are off; results, failures and questions still wake it at once. Before, most background turns ended with nothing to say.
- Tot gets refused by its own rules less often. A hand-off without a workspace uses the project's own checkout, incomplete hand-off details are filled in instead of rejected, a duplicate worker refusal names the thread to continue, and checking a worker's activity no longer needs ownership of its task.
- Apps & connections opens instantly and reads clearly. Installed and Browse are separate views, each split into Apps & plugins, MCP servers and Skills, with category filters only while browsing. Installed apps show their real names, descriptions and icons instead of ids, and catalog entries with no name are summarized instead of listed.
- The work-area tabs and the new-tab button now match the header buttons' size and alignment.
- The composer's text matches the conversation's text size on desktop.
- A second change to a project no longer gets refused while another change is writing there. It waits and starts when the first one finishes, and Tot says it is queued instead of blocked.
- Old worker events no longer replay. Progress older than ten minutes, and anything older than a day, is kept as history instead of starting a Tot turn, so installing the fix for stuck results does not replay weeks of old updates.
- "Tot is working" is now a card above the composer, always first, instead of a line in the conversation. It slides in and out, and the row above the composer grows and shrinks smoothly instead of jumping.
- Finished project-thread cards are smaller and easier to scan: the project's icon with a status badge, a short task title, a one-line summary and one footer for Reply and Details.
- Task titles read as tasks: the first sentence of the request, without an "In <project>," lead-in.
- The task list shows what is actually happening. A task with active work shows a spinner even if it was marked for review earlier, and the counts match the sections. A status you set lapses when you ask for more work on that task. While a task with follow-ups is working, its row shows which change is in progress.
- On hold tasks use the circled pause icon.
- The open tab in the work area stands out from the tab bar in light and dark mode.
- Tot finishes what it said it would after a project thread does its part. Ask it to change something and then open the page, and Tot opens the page itself when the change is done. Before, it reported the change and handed you a link.
- Finished project-thread results no longer get stuck. A result that arrived while Tot was busy could wait indefinitely; it is now retried within seconds.
- Tot handles quick actions itself instead of handing them to a project thread. It starts dev servers, runs tests and commands in a project folder, and opens pages in its browser in the same turn. A request like "start the dev server and open it" now finishes in about 35 seconds instead of two minutes, and Tot actually opens the page. Servers keep running after the turn ends, so your next message isn't stuck behind them.
- Handing work to a project thread no longer fails on the first try when Tot leaves out a title.
- Header buttons have solid surfaces that stand out on the dark canvas. Tasks and Changes come first, with Settings at the edge, and the work area's buttons now line up with them in size, style and height. On phones, Tot sits at the top left of a solid navigation bar that runs up behind the status bar, so it no longer collides with the buttons and iOS no longer blurs them in the home-screen app.
- The Tot update popover shows its state at a glance, from the version change and download progress to the release notes and the next step as a button. The header update button is now a simple arrow. Provider update notices match it, with clearer progress, errors and actions.

- On iPhone, the conversation now scrolls behind the composer and stays visible around it instead of stopping at a dark band above it. “Tot is working” sits in one steady place above the composer with a small pill behind it: follow-up messages no longer move or replay it, and it fades out while you read back through the thread. In the home-screen app, the top controls sit slightly lower, clear of iOS's status-bar effect.

- Keep back-to-back messages ahead of replies while native history catches up. Show Stop immediately after dispatch, retaining an early stop request until its run is available.

- Keep Tot's working status anchored above the composer as messages arrive, and tighten the space below message copy controls.
- Re-enable follow-up sending when the backend acknowledges a message, without waiting for the streamed history to catch up. Uncertain delivery still requires reconciliation.

- Keep Tot's working indicator in a stable reserved row so it does not shift the conversation or restart its animation when another message is sent.


- Answer questions that arrive alongside change requests. Tot separates them, answers what it already knows, sends project questions to the worker, and relays each answer as soon as it is available while implementation continues, instead of replying only that it started work. Answers flag where current behavior differs from what you assumed and keep current, in-progress and verified changes distinct.


- Stop finished tasks sticking at “Checking result” after Tot has answered them in chat. Tot's chat answer now settles the worker report, so the background coordinator is not woken again for the same result, and until Tot records an outcome the task shows “Waiting for review”. No outcome is invented, and the conversation is never delayed for this bookkeeping.

- Toggle the work area with ⌘B (Ctrl+B), including while typing in the composer or the floating desktop composer. ⌘J still works outside text fields.

- Attach several tasks to one message: picking another task adds it beside the others instead of replacing it, each with its own remove button, up to five. One task still continues that task's owner; several inform Tot without binding the message to one task.

- Redesign the composer's settings popover as Run settings: reasoning and service tier are segmented choices, access modes are labeled rows with what each allows, and Hapstack sits under Workflow. Replying to a result card no longer adds a duplicate task chip beside the reply; the task stays attached.

- Show Tot working as soon as a message is dispatched instead of after the host's acceptance round trip; attachment uploads keep their own progress. Label a worker run that ended on a one-line statement of intent as “No result” rather than “Finished”, and hide Details when it would only repeat the summary.

- Move Tasks to a header button beside Changes, with an open count and a dot when something needs you. The panel groups Tot's list into Needs you, Working, To review and Up next, with finished work behind one row, so opening it no longer pushes the composer controls up. Project activity chips above the composer gain live status dots, readable text and a structured thread list. Changes no longer counts “No project” scratch folders as skipped, and its redundant footer is gone.

- Fix rows and buttons turning see-through on hover in dark mode by giving the dark muted, secondary and accent fills solid tones. Tidy the Saved prompts and Project changes popovers with aligned headers, clear hover rows and divided footers, and replace the Changes popover's “not included” disclosure with a chevron row listing each skipped project and why. Rebuild the finished-work card around one title line, a short summary without the leaked “Handoff” heading, and details that open smoothly instead of jumping.
- Own the chat engine as editable `backend/` source with T3's MIT attribution. Build, native checks and fixtures use it directly, preserving installed artifact fields and immutable runtime packaging. Retire the vendor archive and patch chain; retain compact advertised schemas and restore remote-environment and ACP tool guidance.




- Bring Tot's look in line with T3's design overhaul across the app: a near-white zinc canvas in light, a true black canvas with lifted cards and composer in dark, stronger text contrast, a tighter 0.5rem radius, a lighter composer shadow, and system type with Inter as the fallback in place of Geist. Sent messages, inline code and bold text now stand out more clearly, and badges and status chips are rounded rectangles instead of pills. Desktop connection and service screens and the app's launch colors use the same palette.

- Keep project tasks attached to their existing worker when a late background-command or subagent notification starts another native run. Verify the backend's continuation metadata automatically instead of rejecting a related follow-up as moved ownership. Preserve an in-flight operation's original input receipt when another message arrives in the same coordinator run, along with stops, task boundaries and unrelated-run protection.

- Let Tot and its private setup workers create or register an authorized project at its exact host folder and refresh the project list, without requiring a browser session. Restore project-list and Add project requests to Tot's own authenticated handlers. Keep project execution, permissions and stops on their existing paths.

- Scope private execution-worker instructions by the bound application thread, including children sharing Tot's internal workspace. Codex and Claude children receive a small direct-execution role instead of the coordinator's delegation policy; shared workspace hints no longer label every child a coordinator.
- Resolve background task-completion authority through the exact active input receipt, whose event ID differs from its control task ID. Verified read-only inspections can finish assessment and leave Checking without acquiring execution ownership or bypassing holds, stops, user review or shipment gates.
- Backport concise T3 tool descriptions and replace duplicated generic orchestration instructions with Tot-specific routing. Shorten Tot's largest tool descriptions and repeated worker namespace guidance while preserving schemas, handlers, ownership and permission checks.
- Bound model-facing catalogs with short searchable lists and concise option IDs/values, preserving inherited selections and the full composer/discovery catalog. Inherited delegation skips catalog discovery; private host/research children and related project-worker steering have explicit separate routes.
- Route authorized SSH and host checks through Tot’s private shell-capable children instead of treating the main chat’s missing shell tool as an application-wide blocker. Reuse known SSH aliases or inspect the host configuration without changing access or inventing credentials.

- Make mobile Return insert a new line in both composers; send only from the send button. Recover stalled PWA conversation synchronization and uncertain-send transports, replace duplicate acceptance warnings with one saved-message notice, and allow an explicit retry using the original command and message IDs after checking delivery.
- Start a known installed local host during desktop recovery without depending on one connection-error shape. Simplify composer settings into compact rows, show selections immediately, serialize quick changes, and avoid provider rediscovery on every click.
- Present dialogs, menus, selects, tooltips and popovers together after native browser and floating-composer bounds are ready, instead of exposing part of an overlay during capture or resize.
- Hide Tot's thread activity caption once an answer starts or finishes; show only working or thinking before it. Match desktop composer text to the thread while retaining iOS focus-zoom protection. Use plus/minus for Changes, fast-forward for Auto access, and a speed dial for Service tier.
- Keep work-area window associations out of the conversation. An accepted message belonging to a retained window no longer creates an “earlier Tot window” banner or an invalid Open task action; retry temporary link failures quietly without resending the message.
- Keep task bookkeeping in Tot's conversation and scoped private coordinator instead of sending status changes to project workers. Allow exact-result assessments of retained tasks without execution ownership transfer. An explicit user instruction can override any displayed task status or restore automatic status, independently of worker evidence, holds and stops; retain actual execution, approvals and verification receipts.
- Use “Tot is working” (or the saved personal name) instead of “Waiting for model” while a reply is getting started.

- Remove Technical details from finished cards and reliably follow each finished run with Tot's plain-language explanation, even when pushing a follow-up leaves the task's status unchanged. Keep exact-result duplicate suppression separate from later assessment changes.
- Restore the iOS standalone PWA's full-height document and absolute app frame so the composer reaches the bottom without being clipped by the fixed viewport. Keep the document at its origin during keyboard focus instead of applying its focus-scroll offset to the composer again.
- Remove browser automation connection banners and T3-browser wording from Tot's built-in browser. Reconcile late closed-tab errors with fresh native inventory so a recovered page no longer retains a false failure, while preserving genuine navigation and command errors.
- Keep covered macOS shell headers out of native drag hit-testing so expanded work-area add, composer and restore controls remain clickable. Give composer settings clearly filled selections and an access checkmark, and constrain the option grids without a horizontal scrollbar.
- Give finished-run cards a direct Reply action tied to their task and exact result, lead with Tot's delivered explanation, and keep handoff evidence behind Technical details. Keep today's task gates out of historical run cards instead of repeating a contradictory Blocked row below them.
- Restore the installed iOS PWA's status-bar height compensation, remove extra header clearance, and use visual-viewport overrides only for a focused keyboard. Keep the composer above the home indicator without subtracting the resting safe areas twice.

- Keep changing task state out of Tot's stable application instructions; retrieve bounded recovery context only when needed. Dispatch new project work by saved brief reference and steer related follow-ups into their existing worker with only the changed instruction. Keep contracts on durable receipts and initialize worker policy once instead of repeating it in every message.
- Keep native Codex shell execution in project workers and research children. Show foreground model wait separately from observed thinking and tool activity, with opt-in first-provider-event and first-tool timing that excludes background work duration.
- Resolve native worker instructions from the actual bound workspace instead of accidentally applying Tot's coordinator role. Allow scoped foreground/background reads of exact accepted worker results without transferring execution ownership or changing stops, holds or assignments.

- Keep expanded work-area tabs and composer controls outside macOS drag regions, and remove the opacity restart that exposed the chat companion while expanding or restoring the panel.
- Simplify compact task rows to their title, project and one status badge. Distinguish actual user-review/input gates from blockers, retaining full details and provider evidence outside the compact list.
- Briefly confirm successful message and worker-report copies with a checkmark before restoring the copy icon.
- Continue verified native research results against their exact retained original request when preparing a worker brief. Keep completed model turns separate from unfinished accepted work, and preserve stops, holds, addressed requests and session/project boundaries.

- Fit the resting PWA shell to the actual visible viewport, keeping safe-area padding inside the frame so the composer controls stay above iPhone's bottom strip.
- Show Tot's companion and shimmering working caption at the end of the conversation, without a status card beside the task controls. Keep project-worker cards and their controls there.
- Simplify composer settings with compact option groups, a speedometer for reasoning, execution-access icons and a Hapstack logo switch. Remove the repeated model header and helper paragraphs while preserving saved options and access rules.
- Use Hugeicons throughout the interface and annotation controls, retaining provider, project and app brand logos.

- Keep the installed PWA chat in one fixed viewport while the iPhone keyboard opens and closes. Avoid adding document scroll to the shell's position, bound stale Safari pan offsets and re-read delayed keyboard geometry so the header and composer stay in the visible frame.

- Keep elapsed time inside expanded agent details, show a count for grouped project workers and retain individual pause/resume controls. Single-worker chips keep their direct control.
- Keep one workbench panel when expanding or restoring it, use consistent header sizing, and position the floating composer with the app's zoom. Allow its hidden native view to initialize before revealing it.
- Add T3-derived responsive viewport resize rails and corners with pointer capture, keyboard resizing, aspect lock and bounded dimensions.
- Deliver a conversational result for newly completed Tot-owned worker runs instead of treating the compact worker card as completion delivery. Deduplicate completion messages by their exact report, including follow-ups on an already completed task.
- Show the provider's actual failure message and code, including model-capacity errors, instead of repeating a generic Provider error label.

- Keep late closed-tab command errors attached to their original browser tab, refresh the native inventory to confirm closure, and retain genuine failures without replaying actions.

- Give Tot the desktop’s exact-worker pause/resume controls in chat, using a genuine current user instruction and preserving unrelated holds and approvals. Resume keeps the same thread and edits and reconciles retries without duplicate work.

- Keep composer activity in one row with matching card heights and fully visible borders and pause/resume controls.

- Move project-agent pause/resume controls and live elapsed time into chat's inline project activity. Keep paused workers available to continue in the same thread, remove the top-right agent popover, and omit redundant project prefixes from activity titles without changing saved thread names.

- Restore host-side Files, Changes and Changelog for Tot projects imported from a disabled local T3 registration of the same folder. Keep genuinely remote or conflicting checkouts blocked. Recover browser status and new open requests when the same desktop confirms a previously known saved page disappeared after restart, without replaying navigation or actions.

- Keep ordinary follow-ups together in the active native T3 turn through live steering. Preserve user message order and queue only when the active turn cannot accept steering, including compaction. Ordinary chat remains separate from task creation and cleanup.

- Stop treating overlapping chat messages as unfinished assignments that need a second model turn to verify their replies. Keep explicit retained work, accepted tasks, project workers and native child results durable, and retire queued legacy chat-only cleanup checks after their original turn completes.

- Scope the agent indicator and worker inventory to Tot-owned threads and their descendants in the exact environment. Exclude unrelated regular T3 Code work and private conversation/coordinator roots, while retaining tracked legacy Tot workers.

- Preserve a healthy chat connection when the Tot window regains focus, using the native RPC liveness check before reconnecting. Keep answered-request housekeeping out of chat updates, and accept task confirmations from overlapping messages in the same live turn without repeated source or request-id errors.

- Accept a user’s confirmation that a task is fixed or satisfactory without another worker-proof verification job. Remove accepted tasks from the active bar immediately, retain their history and reopen them for new scope or explicit corrections without fabricating merge/shipment evidence.
- Support complete paginated task reviews in chat with outcomes, status explanations, linked PR states and observed head/merge commits, including older completed tasks.
- Settle idle Tot-owned project and private threads after accepted completion or retained private results, using native snapshot guards. Keep history, active work, pending decisions, holds and keep-active controls; skip shared threads still serving unfinished tasks and avoid polling acknowledged settlements.


- Keep full task titles, delivery statuses and shipment labels readable in compact chat results and the task list by wrapping them instead of cutting them off.


- Clean up Projects settings with a compact repository list, padded add form and secondary T3 import. Hide Tot’s internal conversation/scratch folders in this view without changing their records. Discover Zen browser profiles on Mac and Linux using the existing Firefox cookie reader and consent/lock protections.


- Correct Grok’s flat catalog status parsing and expose owned-plugin management using native inspected state, keeping inherited plugins read-only and preserving new-install trust. Keep Muse installed packages visible alongside marketplace discovery.
- Unify Apps & connections around provider-native catalogs using the compact Connections layout, automatic discovery, searchable available apps and a separate Installed section. Prefer native package names, descriptions and safe logos, retain supported native actions and review gates, and preserve installed entries when discovery fails. Keep existing shared connection data intact.
- Remove duplicate decision/Answer cards from Provider settings. Keep real conversation approvals and repair controls, and move executable/install details into Configure.


- Manage routines from chat with the existing Tot routine tools and from Settings with direct on/off controls and recent run history. Follow T3's ten-minute grace for missed fixed-time runs and wait a full interval after a run finishes. Repeated enable actions and title-only edits preserve cadence; accepted and uncertain runs retain their original receipts.

- Keep provider compaction and routine memory bookkeeping quiet while preserving queue controls, real errors and approval requests. Publish background updates only for new durable outcomes, with bounded task labels and summaries; retain duplicate-suppression state across recovery.
- Retrieve relevant durable decisions before unrelated profile entries consume the memory response budget. Keep facts, corrections, task ownership and searchable history in Tot's existing local database independently of provider compaction, with scoped retrieval and preserved source evidence.
- Recognize exact saved checks inside native shell launchers, invalidate older verification-cache generations, and retry temporary evidence-read failures at a bounded interval. Publish handoff field limits before submission. Keep verified full shipments delivered while independent cleanup remains pending; preserve explicit holds and remaining scope.

- Accept chat follow-ups into the native queue while context compacts, keeping the conversation and next draft available. Keep steering normal active work and wait for provider compaction before generating the queued reply.

- Let paired Mac, desktop and phone clients register their own uploaded chat attachments and synchronize saved prompts under their existing chat permissions. Keep read-only devices unable to change drafts or attachments.
- Clear the composer after saving a prompt with attachments, comparing the original local draft instead of server-assigned image IDs. Wait for pending uploads, preserve newer edits, and allow saving text while reconnecting.

- Keep loaded chat, composer and project state stable while renewing foreground authorization. Ignore retired stream callbacks and share the startup metadata read. Preserve original task and child-result owners across restart while allowing the private coordinator to inspect only its explicitly scoped parent results, without transferring execution or acknowledging delivery.

- Keep virtualized chat rows stable during bookkeeping-only stream updates, and retain report checks across large recovery batches so they do not evict one another on every tick.

- Keep private background controls with their Tot coordinator during recovery instead of retrying them through the legacy worker connection. Check dispatch ordering without repeatedly loading historical prompts, so recovery leaves CPU time available for client connections and active work.
- Use indexed reads for pending decisions and worker recovery receipts, and reuse task membership snapshots during wake checks instead of repeatedly scanning unrelated saved history.
- Retain task and report caches across transport-cursor updates, share task snapshots with the state feed, and omit historical prompts from agent and pending-input metadata reads.
- Refresh the agent inventory from one supported T3 shell snapshot per environment instead of listing threads separately for every project. Retain the existing scoped MCP reads when a shell read grant is unavailable.
- Reuse exact-run report checks while the authenticated conversation stream is synchronized, refreshing on cursor or authorization changes and at a bounded interval instead of downloading unchanged conversation history on every recovery tick.

- Add shared app connections alongside provider-native plugins, with recognizable local icons, categorized search, progressive HTTPS/OAuth setup and validated connection states. Keep credentials on the Tot host, bind sign-in callbacks to the initiating device and origin, and grant tools only to selected compatible Tot or project conversations. Reconnect clears grants; disconnect cancels pending sign-in and blocks further calls. Existing provider sessions may need a fresh session to refresh tools.

- Label background chat updates with their project and task, suppress dismissed no-change housekeeping, and keep inline work history in project chats while preserving the activity chips above Tot's composer. Read accepted historical worker results and continuation evidence through their original authorized environment. Reuse the validated native invocation when dispatching project work to avoid a redundant conversation read.

- Simplify catch-up rows with wrapping task names, one short status and expandable decisions, shipment details and actions. Size project activity pills intrinsically so hidden-to-visible transitions cannot leave their text outside the border.
- Stage image messages while their initial upload is still progressing, retain explicit recovery records for unfinished attachments, and register saved draft bytes with native chat on the host without downloading and re-uploading them through the browser.
- Keep the PWA shell in one positioning coordinate system during keyboard focus. Refresh conversation authorization and replace suspended transports on foreground/network return while preserving history, drafts and uncertain-send protection.
- Hide Browser navigation on mobile while retaining desktop browsing and stored tabs. Keep Routines management in Settings and remove work-area entries.
- Snapshot future chat browser wrappers and launchers into private content-addressed paths. Keep installation and activation behind the user's explicit instruction, independently of source edits, merges and publication. Existing services using a build-output wrapper require a separately authorized migration.
- Open selected agents in the work area before fetching their details, using the exact selected environment and run. Reuse project-logo requests and browser-cached bytes with versioned, environment/account-scoped URLs; refresh changed icons even when their file path stays the same.

- Fix conversation loading on packaged Node versions with stricter SQLite bindings, and keep background connection failures separate from the main chat status.

- Local updates recognize the recorded move from external workers into Tot-owned projects while preserving the same Tot instance and conversation.

- Move new project execution into Tot-owned project threads, separate from the main conversation and private background coordination. Import previously connected local T3 repository folders without moving code or changing existing T3 worker identities. Add Settings → Projects with direct folder registration, a desktop host-folder picker, import retry and per-folder errors. New work requires the capable Tot backend and never falls back to regular T3. Preserve task scope, stop and approval gates, and defer backend updates while owned threads are busy.

## 0.6.0-alpha.37 - Publication pending

- Add an Apps & connections page to Settings: choose a provider, search its native plugin and MCP catalog by category, and see logos, short descriptions and Added, Disabled or Add states. Apps appear only when the selected provider reports them. Adding, enabling, disabling, updating and removing still show the exact native change for review first. Open it from a provider row in Providers.

- Simplify Browser settings: pick the source browser and profile from logo cards, keep the one-time cookie import consent line visible, and move the longer import limits into an expandable list. Import progress, cancellation and errors are unchanged.

- Show outgoing messages and local image previews while chat attachments upload. Keep upload progress beside attachments, begin Tot response activity after acceptance without a Sending label, retain failed drafts and attachments, and protect uncertain sends from duplicate submission.

- Keep task completion and cleanup verification in bounded background reconciliation so Tot can answer new messages. Preserve exact genuine steering authority during worker notifications, retain unfinished requests and task gates, and keep checkout, branch and base evidence inside expanded worker reports.

- Make worker result cards compact: a clear Finished or Failed state, the project and task identity, a two-line summary and expandable Details with the full report and a copy action. Show "Not shipped" beside a task's status instead of only in its tooltip.

## 0.6.0-alpha.36 - Publication pending

- Reuse logins by explicitly importing cookies from supported browsers on the same desktop. Keep the existing local browser profile, report partial imports accurately, and require protected Linux keyring storage for persistent browsing. Passwords and passkeys are not imported.

- Add provider-scoped Plugins & services management in Settings, with supported native package actions and HTTPS MCP registration. Keep native scope and permission review explicit, service authentication manual, and unsupported or unconfirmed states visible.

- Load long conversations in bounded pages, restore compact snapshots without duplicate turn items, and omit duplicate activity history from the native shell. Preserve older history, held work and cursor-based reconnect.

- Refresh the README with current setup boundaries and fictional walkthrough images.

- Keep a short worker-reported result visible when a worker finishes. Bind task outcome cards to their exact direct result messages even without a coordinator run, so unrelated project replies cannot take their place. Keep successful routine progress bookkeeping out of “Worked” rows while preserving failures and approval gates.

- Show send activity from the local chat receipt before the streamed run arrives. Keep old message-based questions in history without letting them hold Tot's “Needs you” indicator after a newer user message. Live approvals and blocking questions retain their gates.

- Keep a smaller coordinator policy in default context and load optional guides when needed. Restore bounded saved task requirements, owners, decisions, risks and next steps after context changes without a model lookup.

- Stop repeated recovery failures after ten attempts or thirty minutes, retain their results and show a durable blocker. Explicit reconciliation retries saved work while preserving holds, stops and uncertain acceptance.

- Make a compact task run receipt available through work context, including saved routes, owners, checks, recovery and delivery references. Record supported provider-turn usage once, disclose partial or shared coverage and keep unknown costs unknown.

- Verify required worker checks against native command exit status for the exact accepted run before review or completion. Missing native evidence stays blocked. Cache verification reads and reject raw thread, workspace and schedule mutations through Tot's model gateways.

- Run a fixed, bounded Linux harness check on pull requests, covering milestone, routing, recovery, contract and evidence gates without packaging or a full-suite run.

- Keep project work unfinished when its accepted-run handoff has missing, unrun or failed checks. Review and completion require passing checks or a reasoned check exemption in the saved task contract; saving progress or a handoff remains available.

- Require a saved, versioned task contract before project-worker dispatch through either Tot route, binding the goal, root, file scope, constraints, acceptance criteria and check requirements to the accepted request. Reject unprepared dispatch and retain existing accepted receipts on replay.

## 0.6.0-alpha.35 - Publication pending

- Open the work-area add menu with a subtle anchored fade, starting after the native browser page clears the menu so its opening stays visible. Respect reduced-motion preferences.

- Finish each task with one compact, expandable outcome under Tot's latest reply about it: whether it is ready for review, done or shipped, what changed, what still waits on you, and its pull request or verified shipment links. Open the result in the work area, or reply about that exact task. Review-ready or merged work is marked as not shipped until a verified shipment exists. Keep review checklists and generated report text inside the expansion instead of repeating them in the conversation. Apply the same compact presentation to earlier reports, keep Reply on the collapsed row, and use the project's own icon and name.

- After you have been away or restarted Tot, show a short catch-up above the composer with newly finished tasks and decisions waiting on you, decisions first. Dismissing it marks those updates as seen for this host and conversation; open decisions stay on their tasks.

- Let the companion show real state: it looks up while a decision needs you, leans into work during Tot's replies and background tasks, and gives one brief settle when an outcome lands. Short blips do not change its mood. Your appearance, color, nickname, animation setting and reduced-motion preference still apply; without motion it holds still poses.

- Keep composer text the same size when activity details open, and reserve room for Mac window controls in the expanded work-area tab bar.

- Show a quiet connection screen when the Tot host is unreachable, with automatic reconnection, Tailscale guidance and access to connection settings. Keep an existing conversation and draft in place during recovery.

- Capture native browser screenshots without scaling the website's live surface, keeping agent inspection from flashing the page.

- Verify Mac app signatures after extracting the release archive, using the same check as the updater before publication.

## 0.6.0-alpha.34 - Publication pending

The candidate is tagged at `072854b70af8a41c11c17293389182f065525e8a`; [publication workflow 40186189829](https://github.com/hapwi/tot/actions/runs/40186189829) was blocked before packaging by the GitHub Actions budget. The menu, outcome, catch-up and companion changes in alpha.35 are not included in that tag.

- Keep composer text the same size when activity details open, and reserve room for Mac window controls in the expanded work-area tab bar.

- Show a quiet connection screen when the Tot host is unreachable, with automatic reconnection, Tailscale guidance and access to connection settings. Keep an existing conversation and draft in place during recovery.

- Capture native browser screenshots without scaling the website's live surface, keeping agent inspection from flashing the page.

- Verify Mac app signatures after extracting the release archive, using the same check as the updater before publication.

## 0.6.0-alpha.33 - Publication pending

The candidate is tagged at `79d30e985450548de3f0f7b3ccbb38b693cf5482`; [publication workflow 40184859135](https://github.com/hapwi/tot/actions/runs/40184859135) was blocked before packaging by the GitHub Actions budget. The composer and Mac tab-spacing fixes in alpha.34 are not included in that tag.

- Show a quiet connection screen when the Tot host is unreachable, with automatic reconnection, Tailscale guidance and access to connection settings. Keep an existing conversation and draft in place during recovery.

- Capture native browser screenshots without scaling the website's live surface, keeping agent inspection from flashing the page.

- Verify Mac app signatures after extracting the release archive, using the same check as the updater before publication.

## 0.6.0-alpha.32 - Publication pending

The release candidate is tagged at `5e745b560bb12300c496f2195742819172bd8210`; publication is blocked by the GitHub Actions budget. The browser and connection fixes in alpha.33 are not included in that tag.

- Verify Mac app signatures after extracting the release archive, using the same check as the updater before publication.

## 0.6.0-alpha.31 - 2026-10-25

Published [v0.6.0-alpha.31](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.31) from `7ce4f4197db895fc0823f77f2b09c4ba408dac3e` through [PR #152](https://github.com/hapwi/tot/pull/152), including changes from PRs #145–#151. Publication at `2026-10-25T01:34:37Z` is verified by [release workflow 40150913999](https://github.com/hapwi/tot/actions/runs/40150913999), with the release marked Latest.

Linux and Mac builds, package verification and isolated host/backend startup passed. Verified all ten uploaded asset records, six downloaded metadata/installer hashes, both manifest source identities and the tagged installer. Focused checks and affected-surface observations are recorded in the implementation PRs; no routine full-suite validation was run. Physical mouse dragging and Mac browser reconnection remain unverified. This release does not claim to resolve the newly observed request-focus rejections or remote browser streaming latency. Installed runtimes were not changed. Mac packages remain unsigned and unnotarized.

- Keep the new-tab button next to the last work-area tab when long page titles are truncated.

- Align activity cards with Tasks without clipping their top borders in the composer row.

- Keep worker file reports in a compact expandable Files card without a Proof heading or duplicate file list. Guide workers to keep routine handoff documents and bookkeeping internal while sharing useful requested outputs.

- Drag the composer activity row horizontally with a mouse to reveal more cards, while preserving ordinary card clicks and native touch/trackpad scrolling.

- Make Tot's activity-card face clearer and retain its natural blinking and subtle movement, respecting motion preferences.

- Use the chosen Tot character for Tot's own activity card, alongside project favicons for T3 project work.

- Keep the floating composer while reserving reliable scroll space after the conversation, so its last messages and tool activity can scroll fully above the activity bar.

- Open ordinary chat web links in Tot's browser; preserve modified clicks for the external browser. Wait for a newly attached desktop page's backend connection before reporting browser availability, without reopening the page or replaying actions.

- Group active T3 threads from the same project into one compact card with a count and expandable thread list. Keep composer activity in one horizontally scrollable row.
- Name the project in activity for project-specific questions and research using known project names and run-scoped context, while leaving ambiguous requests unassigned.

- Identify active T3 project threads by project name and favicon in the compact activity cards. Keep provider icons for internal background tasks.
- Describe project tool activity without treating an intermediate tool error as failure of the whole project; individual errors remain available in the expandable details.

## 0.6.0-alpha.30 - 2026-10-24

Published [v0.6.0-alpha.30](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.30) from `013a25cf5a5a5581c023c8315c6d8869b8d15353` through [PR #143](https://github.com/hapwi/tot/pull/143). Publication at `2026-10-24T21:50:00Z` is verified by [release workflow 40135658735](https://github.com/hapwi/tot/actions/runs/40135658735), with the release marked Latest.

- Ask for one final response to ordinary chat without a separate commentary reply, including after context compaction. Show “Refreshing memory” in the compact activity card while the provider actually compacts context.

## 0.6.0-alpha.29 - 2026-10-24

Published [v0.6.0-alpha.29](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.29) from `d02b11478ebe3dae8595770317097f76f62f3a49` through [PR #142](https://github.com/hapwi/tot/pull/142). Publication at `2026-10-24T21:42:54Z` is verified by [release workflow 40135157154](https://github.com/hapwi/tot/actions/runs/40135157154), with the release marked Latest.

- Keep child-completion updates atomic without disconnecting the conversation stream, including when completion arrives inside another update.
- Preserve the originating request for in-flight work during overlapping messages, and reliably schedule one closeout check when a child finishes after its parent.
- Keep original requests available to their bounded follow-up checks, provide accepted child references directly, and accept delivered-result evidence when closing a request.

## 0.6.0-alpha.28 - 2026-10-24

Published [v0.6.0-alpha.28](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.28) from `c1db24b44debfe77e349e5e231c17be020ebe9ec` through [PR #139](https://github.com/hapwi/tot/pull/139). Publication at `2026-10-24T10:03:05Z` is verified by [release workflow 40083479278](https://github.com/hapwi/tot/actions/runs/40083479278), with the release marked Latest. Detailed limits on performance evidence remain in [the harness evidence](docs/harness-efficiency.md).

- Show Tot and each background job in separate compact activity cards with stable wording, subtle shimmer and smooth sizing. Keep Tasks in the same row, open its list on demand and collapse it after attaching a task to a message.
- Smooth message sending, streamed replies and page refreshes. Preserve message bubbles through confirmation, reserve composer activity space and show copy/reply controls on hover or keyboard focus without shifting the conversation.
- Improve chat tables with consistent borders, alignment, compact spacing, wrapping and Markdown copy. Wrap long text and code while preserving their copyable contents.
- Show project work as compact expandable lines with favicons and clear working/completed wording. Present worker results as inline cards and keep technical details inside expandable disclosures.
- Align project tabs and branch controls, distinguish Uncommitted and Branch buttons, and remove redundant picker and routine labels.
- Keep accepted background work attached to its original request across new messages and reconnects. Allow validated task-owned updates to close out that request after its original turn ends, while retaining ownership and stop protections.
- Supply bound request identity automatically, reuse verified request context and briefly cache successful model catalogs with explicit refresh and recovery. Keep successful bookkeeping out of chat and add optional timing measurements without recording private content.
- Recover an existing browser page after a connection interruption without reopening or replaying actions. Keep delegated browser work on its first resolved computer.
- Report omitted browser content and unread frames accurately. Confirm requested literal text before truncation and provide clearer locator guidance.
- Default background work to Tot's current provider, model and settings unless another is requested. Prioritize independent dispatch and preserve accepted jobs while answering follow-ups.

## 0.6.0-alpha.27 - 2026-10-24

Published [v0.6.0-alpha.27](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.27) from `215a54281917545042c7cbd72e89470db29566c2` through [PR #137](https://github.com/hapwi/tot/pull/137). [Release workflow 40074632571](https://github.com/hapwi/tot/actions/runs/40074632571) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. Verified all ten uploaded asset records, six downloaded metadata/installer hashes, both manifest source/archive identities and the tagged installer. Published at `2026-10-24T07:38:03Z` and marked Latest.

51 focused checks passed across capture/masking, compound actions, native authority, instruction bounds, device routing, duplex transport, paired-device revocation and backend-process pipe integration. Controlled counts show two model tool boundaries and parent projection reads reduced to one; a 1,500-event burst uses zero per-event HTTP posts, and 500 ordered backend commands use one initial ticket POST and zero per-command HTTP posts. These are synthetic/fixture results, not physical Mac or model-inference latency measurements. No full-suite or typecheck was run. Installed runtimes were not changed by this shipment. Packages remain unsigned and unnotarized.

- Combine a grounded browser action, optional semantic wait and text-only observation in one Tot tool call, preserving partial outcomes without replaying actions.
- Skip screenshots for text-only snapshots while retaining password masking, image/save capture and references; remove invisible desktop cursor pacing and post-action favicon waits.
- Use persistent authenticated browser channels with bounded queues, one-use upgrade tickets and connection-generation checks. Retain device/child ownership, local logins, human takeover and older-client compatibility.
- Add opt-in browser timing and transfer metadata to measure tool, capture and transport costs without logging page contents or credentials.

## 0.6.0-alpha.26 - 2026-10-24

Published [v0.6.0-alpha.26](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.26) from `5824f42b955a4cc052ef5a325faa650d4b5f5a5e` through [PR #135](https://github.com/hapwi/tot/pull/135). [Release workflow 40071683643](https://github.com/hapwi/tot/actions/runs/40071683643) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. Verified all ten uploaded asset records, six downloaded metadata/installer hashes, both manifest source/archive identities and the tagged installer. Published at `2026-10-24T06:53:16Z` and marked Latest.

Four focused checks passed: three update-status checks and an isolated paired-device API regression covering shared name/color saves, normal/native snapshots, state deltas, read-only delta access and rejected read-only writes. Before the fix, that regression reproduced a successful preference save followed by a rejected state delta. No full-suite, typecheck or interactive Mac/UI verification was run. Installed runtimes were not changed by this shipment. Packages remain unsigned and unnotarized.

- Keep Updates last in Settings, check for newer host releases when its page opens, and show outdated status without treating an earlier completed update as proof that Tot is current.
- Allow authenticated paired devices to read state deltas, so saved names, colors and other shared settings remain visible after refresh instead of reverting to stale values.

## 0.6.0-alpha.25 - 2026-10-24

Published [v0.6.0-alpha.25](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.25) from `c71bd450382449d2f2e479b6a32aebe22e54766e` through [PR #132](https://github.com/hapwi/tot/pull/132) and [PR #133](https://github.com/hapwi/tot/pull/133). [Release workflow 40070506789](https://github.com/hapwi/tot/actions/runs/40070506789) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. Verified all ten uploaded asset records, six downloaded metadata/installer hashes, both manifest source/archive identities and the tagged installer. Published at `2026-10-24T06:34:56Z` and marked Latest.

17 focused browser-authorization and environment checks passed, plus a dimension diagnostic for all device presets, rotation, fitting and invalid-size rejection. No full-suite, typecheck, lint or interactive browser/Mac verification was run. The reported Settings tab-switching failure remains unreproduced. The existing installed host and Mac app were not updated by this shipment. Packages remain unsigned and unnotarized. Device presets emulate viewport dimensions rather than another operating system or browser engine.

- Allow already-approved control devices to register and reconnect their local browser through the pairing guard, retaining the full-control and device-ownership checks.
- Avoid unnecessary Settings-opening work when the native composer is inactive, and ignore late hide requests for browser tabs that have already closed.
- Manage worker computers and paired devices from any approved full-control device, with clearer host/device grouping, access expiry and copyable T3 approval links.
- Keep Tot's name and color shared across connected devices; save only changed preferences so unrelated saves cannot overwrite a newer choice from another device.
- Add a browser device toolbar with Responsive dimensions, all 17 standard T3 device presets, editable sizes, rotation and aspect-ratio locking for local desktop and host browser tabs.

## 0.6.0-alpha.24 - 2026-10-24

Published [v0.6.0-alpha.24](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.24) from `08b780ce9cd105aa2994ab7f3e54f069c0f7a92b` through [PR #130](https://github.com/hapwi/tot/pull/130). [Release workflow 40068668067](https://github.com/hapwi/tot/actions/runs/40068668067) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. Verified all ten uploaded asset records, six downloaded metadata/installer hashes, both manifest source/archive identities and the tagged installer. Published at `2026-10-24T06:07:13Z` and marked Latest.

Earlier focused browser transport, context and sizing checks passed before the user requested manual testing. Later annotation, floating-composer, picker and Settings changes were not browser-tested; a source-level instruction-size check passed. No full-suite, lint, typecheck or physical Mac-to-Linux verification claim is made. Dev Tot was relaunched from merged main; the user's installed host was not updated. Packages remain unsigned and unnotarized. Browser tools use Tot's own gateway; the inherited provider server label remains `t3-code`.

- Give updates their own Settings page, keep Routines with the other navigation items, and shorten unnecessary helper text.
- Improve Graphite and Silver companion faces; distinguish the development app with a yellow companion and the name Dev Tot without changing saved preferences.
- Add browser annotations for selected elements, regions and drawings, attached to chat with page references and screenshots.
- Exit annotation mode with the toolbar toggle or Escape, and keep the page painted during browser-menu transitions.
- Group browser annotations into compact reference cards and remove their linked screenshots and comments together without changing separately typed message text.
- Make model-picker hover and current selection clearer, and keep model and favorite changes visually stable while saving.
- Float the composer over covering work-area pages, keeping content visible around it; start collapsed and remember each tab's choice for the session.
- Keep browser navigation and the address bar at the top of blank, closed and restored tabs; use Brave Search for address-bar searches.
- Show recent pages directly when a browser tab has closed, with no extra New tab step.
- Avoid leaving a keyboard focus ring on the work-area Add button after dismissing its menu with the mouse.
- Improve desktop browser automation recovery during busy pages and reconnects, preserve shared login profiles across new tabs, and prevent a tab-close crash.
- Give Tot's browser tools explicit names and attachment status, and avoid recreating closed local pages during reconnects.
- Reduce duplicate application context in chat while retaining the native conversation and on-demand project retrieval.
- Allow wider work areas while preserving a useful minimum chat width and existing full-screen behavior.
- Close work-area tabs first with Cmd/Ctrl+W, then allow the app window to close normally when no work-area tab is open.
- Simplify Saved prompts with compact previews, clearer keyboard controls and separate restore/delete actions.

## 0.6.0-alpha.23 - 2026-10-24

Published [v0.6.0-alpha.23](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.23) from `cb8d077a3e84cd1c36ece02949331bd6b9d177a5`, including [PR #127](https://github.com/hapwi/tot/pull/127) and [release metadata PR #128](https://github.com/hapwi/tot/pull/128).

- Use temporary background threads as Tot’s internal help without creating named bots. Keep child reports and delegation payloads out of the main chat; Tot provides the answer. Retain delegated requests across parent turns, preserve original-request attribution, and wait for native result events instead of scheduling polling turns.
- Keep independent T3 project dispatches scoped to their request owners and reuse accepted dispatch receipts without another catalog lookup or launch.

## 0.6.0-alpha.22 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.22](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.22) from `da96f8204d3816f8db30372739fd95d0584a5d7c` through [PR #125](https://github.com/hapwi/tot/pull/125). [Release workflow 39978113649](https://github.com/hapwi/tot/actions/runs/39978113649) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. All ten asset records, downloaded metadata hashes, both manifest source/archive identities and the tagged installer were independently verified. Published at `2026-10-23T15:28:48Z` and marked Latest.

11 focused coordinated-update checks passed. Installed alpha.22 on the authorized Linux host through the actual web Settings update button, observed confirmed completion and an automatic web refresh, and verified the single-version update display. Both services are active at the exact release source, the existing instance and chat environment were preserved, and Tailscale HTTPS responds successfully. Verification used isolated Chromium; the physical Mac/PWA and desktop recovery popover were not directly exercised. No full-suite claim is made. Packages remain unsigned and unnotarized.

- Present host updates as one Tot update and one version across web and desktop. Keep partial installations marked incomplete, show one update card, and retry already-authorized updates without a second confirmation.

## 0.6.0-alpha.21 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.21](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.21) from `bd8e4ed1e9a715b9eb88392d26d584578f90ca1f` through [PR #123](https://github.com/hapwi/tot/pull/123). [Release workflow 39976673607](https://github.com/hapwi/tot/actions/runs/39976673607) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. All ten asset records, downloaded metadata hashes, both manifest source/archive identities and the tagged installer were independently verified. Published at `2026-10-23T15:19:21Z` and marked Latest.

11 focused update-boundary and coordinated-update checks passed. At the user's request, recovered the Linux host from the alpha.19 backend/alpha.20 desktop mismatch, then used the real web Settings update controls to install alpha.21. The request progressed through queued, downloading and installing to completed; both app and backend report alpha.21 and the exact release source. Both services are active, the existing instance and chat environment were preserved, and the Tailscale HTTPS page responds successfully. Browser verification used isolated Chromium after two native preview snapshot timeouts; the user's physical Mac/PWA was not exercised. No full-suite claim is made. Packages remain unsigned and unnotarized.

- Renew the owned backend's authorization before the upgrade safety check so an older installation can gain newly required scopes without rolling back the update.
- Report backend installation failures after the desktop relaunch to the original PWA/web update request. Preserve the actual installer error and permit retry without claiming completion.
- Keep host-controller heartbeats active during installation and expose download progress or the reason an update is waiting for active work.
- Bound web update requests and status polling, show disconnected/error states instead of an unexplained spinner, and reload the PWA once the exact requested app/backend versions confirm completion.

## 0.6.0-alpha.20 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.20](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.20) from `d8c639654863c302ce02c1a4f440b5961c3c4d2c` through [PR #121](https://github.com/hapwi/tot/pull/121). [Release workflow 39974011130](https://github.com/hapwi/tot/actions/runs/39974011130) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. All ten asset records, downloaded metadata hashes, both manifest source/archive identities and the tagged installer were independently verified. Published at `2026-10-23T15:01:01Z` and marked Latest.

37 focused updater, agent-tab, browser/routing, package-import and instruction checks passed. An isolated real backend with two Electron clients verified direct clicking/typing, existing-page adoption and device-relay navigation without changing the second client. Physical Mac-to-Linux/Tailscale and a live model-driven browser operation were not exercised. One existing native-integration assertion expects reference-identical specialist-decorated worker schemas; existing scoped type diagnostics remain. No clean full-suite claim is made. No user app installation or service restart was performed; isolated test processes and merged task branches were cleaned up. Packages remain unsigned and unnotarized.

- Keep desktop browser pages on the requesting Mac or Linux computer, with native clicks, typing and local logins. Route Tot and child-task automation to that exact device through Tot's authenticated connection; fail explicitly on disconnect instead of opening a Linux replacement. Web clients retain separate host-browser tabs.
- Reuse T3's desktop CDP relay and native backend browser channel. Preserve native file pickers, reconnect after DevTools closes, publish already-loaded page state, and reuse an existing agent browser tab unless another is requested.
- Finish a coordinated desktop/backend update once. Reuse the registered HTTP protocol handler, retain retry intent until the updated interface reconnects, and refresh the installed receipt before offering another completion step.
- Remove Agents from the work-area Add menu. The top-right agents control reuses one tab per distinct agent/environment; multiple browser tabs remain available.
- Explain device-local browsing and remote development addresses in Tot's runtime instructions. Older streamed tabs can reopen locally; host cookies do not migrate. Automated cross-device file transfer and desktop downloads remain unsupported.

## 0.6.0-alpha.19 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.19](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.19) from `70d1e65a7676879f41e79d745a38dd5c80525118` through [implementation PR #118](https://github.com/hapwi/tot/pull/118) and [release metadata PR #119](https://github.com/hapwi/tot/pull/119). [Release workflow 39964954280](https://github.com/hapwi/tot/actions/runs/39964954280) passed Linux and Mac builds, package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata hashes, both manifest source/archive identities and the tagged installer were verified. The earlier candidate attempt stopped before draft creation because its candidate marker was missing; the same unpublished version was corrected before this successful run.

35 focused checks passed, plus an isolated real-backend browser check with two clients covering keyboard input, exclusive control/hand-back, visible content under menus and split drag release/blur. Physical Mac-to-Linux/Tailscale operation, a live model-selected specialist run and the retained Electron-only verifier were not exercised. Existing scoped typecheck diagnostics remain. No device installation or service restart was performed. Packages remain unsigned and unnotarized.

- Share browser tabs between Tot’s own agent and its work area using Tot’s separate backend. Stream pages through the existing authenticated host connection, including remote clients over Tailscale, with exclusive control and per-specialist tabs. Preserve normal T3 as the separate project-worker application.
- Keep the page visible under browser menus, offer migration from older device-local tabs, and end split resizing on release, capture loss or blur instead of letting hover continue a stale drag.
- Show submitted messages and working feedback immediately, keep the bubble until its visible server row arrives, and remove ordinary Sending/Sent labels while retaining uncertain-acceptance recovery.
- Add saved specialist jobs, anti-jobs, voice and wake policy to native child tasks and project-worker briefs. Read profiles back after saving; bind only existing authorized Tot routines. Preserve targets, model options, task receipts, permissions and stop gates.
- Forward browser-stream WebSockets through the development proxy, keep remote host-local URLs inside the shared browser, and update Tot’s browser guidance and the Grok Bot/Claude Duet comparison.

## 0.6.0-alpha.18 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.18](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.18) from `04a414a7e89caf409be1e252f37b54691b79b1c2` through [PR #116](https://github.com/hapwi/tot/pull/116). [Release workflow 39955453091](https://github.com/hapwi/tot/actions/runs/39955453091) passed Linux and Mac builds, package verification and isolated host/backend startup. All ten assets have SHA-256 records; downloaded metadata hashes, both manifest source/archive identities and the tagged installer were verified. No device installation or service restart was performed. Packages remain unsigned and unnotarized; live conversation behavior remains for user testing. The subsequently reported browser-menu blanking and shared-browser automation work are not included.

- Reduce repeated native tool discovery, memory retrieval and unchanged routine/work writes; keep ready worker results moving past delayed, stopped and obsolete queue entries.
- Recover cleanly ended chat subscriptions, isolate reconnecting sockets and cancel timed-out RPC work without retrying uncertain sends. Prioritize accepted user input over automatic reviews.
- Show questions from the assigned remote computer and keep active shared-worker questions polling promptly when older tasks finish.
- Keep automatic request reviews, worker wakes and routines paused after stopping Tot, including across reconnects, until a newer user message arrives. Recheck the stop gate immediately before sending so an in-flight refresh cannot restart the model.
- Allow choosing the next provider/model during a turn while keeping access-policy changes locked, preserve concurrent run updates when saving the selection, and allow retrying a failed stop.

## 0.6.0-alpha.17 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.17](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.17) from `1e29652ae6d7e82a35d32ecd5b644c12bb671fa3` through [PR #112](https://github.com/hapwi/tot/pull/112). [Release workflow 39946208067](https://github.com/hapwi/tot/actions/runs/39946208067) passed Linux and Mac builds, desktop import/package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata hashes, both manifest source/archive identities and the tagged installer were verified. Selected regressions passed 374 checks with one unrelated baseline ordered-work wording failure; baseline typecheck errors remain. No device installation or service restart was performed. Packages remain unsigned and unnotarized; live conversation behavior after updating remains for user testing.

- Finish task reporting promptly while settling that task's release records in the background, without scanning unrelated shipment history.
- Limit routine thread cleanup to relevant finished top-level conversations, preserving hidden child threads and paused or active work.
- Reduce repeated tool output with single-copy developer briefs, reusable provider catalogs and incremental worker activity reads. Full catalog recovery and explicit activity replay remain available after context loss.
- Stop repeating handled progress updates and older completed results that a later assessed result already covers. Preserve delivery of new results, questions, failures and handoffs across restarts.
- Identify the currently accepted worker run after a follow-up and give clearer guidance for carrying earlier context into a developer brief.

## 0.6.0-alpha.16 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.16](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.16) from `c2d57554466ce03acb76e8652757d702f0598fe5` through [PR #110](https://github.com/hapwi/tot/pull/110). [Release workflow 39935067866](https://github.com/hapwi/tot/actions/runs/39935067866) passed both platform builds, desktop import/package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata hashes, both manifest source/archive identities and the tagged installer were verified. The focused delayed-readiness fixture failed before the fix and passed afterward; five selected startup checks passed. No device or provider installation or restart was performed. Exact live reproduction of the installed update overlap remains unverified. Packages remain unsigned and unnotarized.

- Wait for the installed backend to become ready after a transient service-start failure during updates, instead of immediately showing a connection failure dialog. Keep bounded recovery, retry and cancellation for persistent failures.

## 0.6.0-alpha.15 - 2026-10-23

Published [GitHub Release v0.6.0-alpha.15](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.15) from `5778a52b905161da02b845af06aafa2c55e62d6e` through [PR #108](https://github.com/hapwi/tot/pull/108). [Release workflow 39933479050](https://github.com/hapwi/tot/actions/runs/39933479050) passed both GitHub-hosted platform builds, desktop import/package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata hashes, both manifest source/archive identities and the tagged installer were verified. Six focused regressions passed for request focus, execution-source binding, notification/stop guards, idempotency, scoped changes and retained history. Claude reviewed the scoped fix in two rounds; the actionable findings were corrected with regression coverage. No device or provider installation or restart was performed. The unfinished working-indicator changes are excluded. Packages remain unsigned and unnotarized; live conversation behavior after updating remains for user testing.

- Apply task pause and ordering changes to the explicitly focused request after later chat messages, while retaining stop and authorization checks.
- Read a compact unfinished-task index and change one task at a time, avoiding full task-list resubmissions for a single pause or cancellation. Keep completed and cancelled tasks out of routine reads while retaining explicit history and retry records.
- Publish Tot's alpha versions as regular GitHub Releases and mark the newest publication as Latest, keeping alpha version names and update assets unchanged.

## 0.6.0-alpha.14 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.14](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.14) from `0134730e4964a2e182e57ece4268b5bc6d26f05d` through [PR #103](https://github.com/hapwi/tot/pull/103) and [PR #105](https://github.com/hapwi/tot/pull/105). [Release workflow 39928519318](https://github.com/hapwi/tot/actions/runs/39928519318) passed both GitHub-hosted platform builds, desktop static import validation, package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata, manifest source/archive identities and the tagged installer were verified. The downloaded Linux ZIP's digest, complete static desktop entry import graph and both host helper modules were verified separately. No device/provider installation or restart was performed; target-device relaunch remains for user testing. Alpha.12 requires a corrected desktop replacement before it can complete its backend update. Alpha.13 was cancelled before execution and remains reserved and unpublished. Packages remain unsigned and unnotarized.

- Return the private repository and release services to `hapwi/tot`, retaining the existing updater identity. Alpha.13 remains reserved and unpublished.
- Include the Linux launcher and update-offer helpers in the desktop runtime itself, so the installed app can open and finish the authorized backend update. Fail packaging when the desktop entry point imports missing local modules.
- Use GitHub-hosted Linux and Mac runners after withdrawing the Blacksmith migration. Keep publication, retention and updater identities unchanged.

## 0.6.0-alpha.12 - 2026-10-23

Known packaging defect: desktop startup imports missing helper modules. The app can be replaced but cannot open to finish its backend update. Do not install alpha.12; use the corrected following release. The publication checks below did not exercise the desktop entry point.

Published [GitHub prerelease v0.6.0-alpha.12](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.12) from `068fb92c23d2fe8ef6e671a85ce2886cae9dc2c6` through [PR #101](https://github.com/hapwi/tot/pull/101). [Release workflow 39923100940](https://github.com/hapwi/tot/actions/runs/39923100940) passed both platform builds, package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata, both manifest source/archive identities and the tagged installer were verified. Five focused checks covered launch isolation, managed launcher migration, client installation, coordinated authorization and stale-offer retry. No device or provider installation or restart was performed for this release. Packages remain unsigned and unnotarized; target-device update and live header confirmation remain for user testing.

- Keep Settings with the right-hand header controls, away from the Mac window buttons.
- Isolate Linux AppImage extraction per launch so reopening Tot cannot remove files used by the running app or its updater. Repair only the exact legacy managed launcher, retaining a backup.
- Offer a fresh update check after a host rejects a superseded version, instead of retrying the same stale installer. Keep host-first installation and exact-version protection.

## 0.6.0-alpha.11 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.11](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.11) from `820d5e1f71be655704e3a39d128578b7d377c6a1` through [PR #100](https://github.com/hapwi/tot/pull/100). [Release workflow 39920499505](https://github.com/hapwi/tot/actions/runs/39920499505) passed both platform builds, package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata, both manifest source/archive identities and the tagged installer were verified. The user subsequently confirmed Mac and Linux were updated; the Linux host API reported matching alpha.11 app/backend versions and Codex 0.164.0 through its stable launcher. Packages remain unsigned and unnotarized. A Linux extraction lifetime issue and stale-offer retry are corrected in the next candidate.

- Reopen configured Tot instances using their saved Tot provider selection without reimporting or revalidating the regular T3 worker profile after a CLI upgrade.

## 0.6.0-alpha.10 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.10](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.10) from `206064d4ad1a207b25e622c95b932afed52fa62f` through [PR #99](https://github.com/hapwi/tot/pull/99). [Release workflow 39919785681](https://github.com/hapwi/tot/actions/runs/39919785681) passed both platform builds, package verification, isolated host/backend startup and publication. All ten assets have SHA-256 records; downloaded metadata, both manifest source/archive identities and the tagged installer were verified. No device or provider installation or restart was performed. A remaining bootstrap revalidation issue is corrected in the following candidate. Packages remain unsigned and unnotarized; live provider and Mac update confirmation remain outstanding.

- Refresh provider status on foreground and reconnect, refresh model inventory on manual checks, and repair the recorded implicit Codex bootstrap path at idle without changing intentional pins or provider accounts. Show the configured executable and distinguish latest releases from compatibility recommendations.
- Retain subagent result ownership across parent turns and reconnects, cache acknowledged completed results, and permit scoped result reads without reopening stopped execution. Explain when disconnected T3 prevents project work while Tot chat and research remain available.

- Show subagent status with a colored dot and readable label, with blue for running and green for completed. Separate model and provider details with spacing instead of dot separators.

## 0.6.0-alpha.9 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.9](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.9) from `7e46f071f0c75b8640b1d38ddec16d39e99014d1` through [release preparation PR #96](https://github.com/hapwi/tot/pull/96). Both platform jobs in [release workflow 39912759575](https://github.com/hapwi/tot/actions/runs/39912759575) passed packaging, verification and isolated host/backend startup checks. The publication job stopped at its draft-selection guard. The complete draft was then validated and published by its exact release ID: all ten assets have SHA-256 records, downloaded metadata digests and both manifest source/archive identities match, and the installer matches tagged source.

Alpha.7 and alpha.8 tags remain reserved and unpublished. Release packages remain unsigned and unnotarized. Remote update behavior has focused fixture coverage; live Mac-to-host update confirmation remains outstanding. Updating a host from an older release requires one initial update on its hosting desktop.

- Open a browser tab directly with an address/search bar and no project selector. Permit paired read access to running-page discovery while preserving device and origin checks.

- Update the hosting desktop app and its backend as one explicit operation, retain authorization across relaunch, wait for active work, and verify matching versions before completion. Full-control connected clients can request the same coordinated update and reconnect after restart. Show one finish-update action for an existing mismatch.

- Allow paired devices with read permission to load earlier conversation messages without widening write or origin permissions.

## 0.6.0-alpha.6 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.6](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.6) from `fdb78d7b9f35c9278bd14deed32dc2d6fe66ea09` through [release preparation PR #92](https://github.com/hapwi/tot/pull/92). [Release workflow 39905933543](https://github.com/hapwi/tot/actions/runs/39905933543) passed Linux and Mac packaging, package verification, isolated host/backend startup checks and publication. All ten published assets have SHA-256 records. Downloaded metadata digests, manifest source/archive identities and the tagged installer were verified.

No app, host or provider installation or restart was performed. Packages remain unsigned and unnotarized. Remote pairing passed an isolated API regression; target-device confirmation remains outstanding. Existing hosts require a separately authorized update to enable the new pairing permissions.

- Create and revoke host pairing links from any connected client with full control access. Keep read-only clients restricted and host network administration local.

## 0.6.0-alpha.5 - 2026-10-23

Published [GitHub prerelease v0.6.0-alpha.5](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.5) from `1ff1688ce0ae4a4f58f1742e3b666d138d6929e5` through [release preparation PR #89](https://github.com/hapwi/tot/pull/89). [Release workflow 39904702999](https://github.com/hapwi/tot/actions/runs/39904702999) passed Linux and Mac packaging, package verification and isolated host/backend startup checks. All ten published assets have SHA-256 records. Downloaded manifests, checksums, updater feed and installer match their published digests; both manifests identify the tagged source and matching archive digests, and the installer matches tagged source.

Publication does not install or restart apps, hosts or providers. Packages remain unsigned and unnotarized. New orchestration behavior and update animations have fixture/rendered-state coverage; live provider and target-device validation remain outstanding. Message acknowledgment changes require updating the host separately.

- Match task lookup against the displayed labels and blockers, identify visible task-bar rows, and clarify when a worker result is saved but its coordinator handoff needs attention. Keep bounded retries and task holds.
- Follow T3’s separate ordinary latest-update and exact compatibility-repair paths for provider maintenance.

- Open the installed app against its existing local host without installing an upgrade during startup or connection recovery. Offer local-host updates explicitly in the header and application menu; retain idle-boundary checks after the user requests one.
- Keep optional ordered-work instruction text inside its actual remaining byte budget so saved work cannot overflow the native instruction limit and block startup.

- Expose Tot's own Orchestrator V2 tool catalog, provider/model discovery and child-task lifecycle, with separate `worker_*` tools for regular-T3 project work. Keep native children visible inline with progress, results and Stop, and retain authenticated child scopes and completion delivery.
- Describe the requested outcome and screenshot context in task-report recaps instead of repeating contextless user quotes. Preserve the original message as source evidence.

- Acknowledge saved messages before provider startup or steering completes, accept follow-up steering during startup, and reuse the registered work-area client when sending. Transmission receipts and uncertain-delivery retries remain separate from provider activity.

- Show intervening published alpha release notes grouped by version when updating Tot, and keep preparing, verifying and unpacking visibly busy with reduced-motion support.
- Reconcile provider updates with fresh recommended versions and exact-version installer capabilities. Reject changed targets for review before Retry can install anything.

## 0.6.0-alpha.4 - 2026-10-22

Published [GitHub prerelease v0.6.0-alpha.4](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.4) from `c95a77a4232a1d5825f1b0f66d579f166e8b1e51` through [release preparation PR #86](https://github.com/hapwi/tot/pull/86). [Release workflow 39786119646](https://github.com/hapwi/tot/actions/runs/39786119646) passed Linux and Mac packaging, packaged asset verification, isolated host/backend startup checks and publication. All ten downloaded asset sizes and SHA-256 digests matched GitHub's asset records. Both manifests, ZIP integrity and embedded app/host identities, Mac bundle identity and minimum OS, Mac blockmap and archive SHA-512, Linux updater feed SHA-512 and checksum files, and the published installer matching the tagged source were verified.

This records publication only; the local-host upgrade and user acceptance were left for user testing. No app/host installation, service restart or provider/task-state changes were performed. Packages are unsigned and unnotarized; CI startup and artifact identity do not validate execution on a user's target platform. Send-ack tests cover host receipts for text and attachment messages; upload, network and provider runtime latency were not benchmarked.

- End the message-send spinner when Tot's host has accepted that exact message, without waiting for the provider run to start. Keep provider startup visible as chat activity and retain receipt/uncertain-delivery handling for text and attachment messages.

- Wait for an active Tot Chat turn before upgrading the desktop's local host, keeping the existing host available to finish the run. Retry deferred upgrades automatically, serialize installer attempts, and retain the final idle/identity checks and rollback if new work arrives during preparation. Show a waiting status instead of a startup stack trace for a busy runtime.

## 0.6.0-alpha.3 - 2026-10-22

Published [GitHub prerelease v0.6.0-alpha.3](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.3) from `c74d44fe78264944b136b0331257dcb0e1d5790c` through [release preparation PR #84](https://github.com/hapwi/tot/pull/84). [Release workflow 39780559365](https://github.com/hapwi/tot/actions/runs/39780559365) passed Linux and Mac packaging, packaged asset verification, isolated host/backend startup checks and publication. All ten downloaded asset sizes and SHA-256 digests matched GitHub's asset records. Both manifests, ZIP integrity and embedded app/host identities, Mac bundle identity and minimum OS, Mac blockmap and archive SHA-512, Linux updater feed SHA-512 and checksum files, and the published installer matching the tagged source were verified.

This records publication only; no app/host installation, service restart or provider/task-state changes were performed. The packages are unsigned and were not notarized; package metadata does not validate execution on a user's target platform. Physical iPhone behavior remains unverified. The T3 preview snapshot timed out twice, and the original screenshot-held task state was not fully reproduced.

- Keep Tot’s companion and working line active while its owned agents execute after the chat reply ends. Refresh Tasks when scoped changes or monitoring controls change, and make the coordinator check and maintain its own task bar before reporting status. Preserve paused tasks, blocked/waiting states and exact completion gates.
- Keep the thread’s jump-to-latest button clear of the composer and Tasks bar as they expand or the keyboard opens, with a larger gap and immediate position updates.

## 0.6.0-alpha.2 - 2026-10-22

Published [GitHub prerelease v0.6.0-alpha.2](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.2) from `432952a9330ecfc07ae7b86699cd96335b66fd56` through [release preparation PR #81](https://github.com/hapwi/tot/pull/81). [Release workflow 39777300694](https://github.com/hapwi/tot/actions/runs/39777300694) passed Linux and Mac packaging, packaged asset verification, isolated host/backend startup checks and publication. All ten downloaded asset sizes and SHA-256 digests matched GitHub's asset records. Both manifests, ZIP integrity and embedded app/host identities, the Mac blockmap and archive SHA-512, Linux feed SHA-512 and checksum files, and the published installer matching the tagged source were verified.

This records publication only; no app/host installation, service restart or provider changes were performed. The iOS standalone clearance was checked in Chromium with simulated safe-area values; physical iPhone confirmation remains unverified. The T3 preview snapshot timed out twice and remains unresolved.

- Reserve extra space below the iOS standalone status-bar fade so the top corner controls stay clear. Keep chat and work-area spacing aligned without changing the document height used by the keyboard. Native iPhone confirmation remains required.
- Include the browser address helper in packaged hosts, fixing the missing-module startup failure that prevented the first 0.6.0-alpha.1 release attempt from publishing on Linux and Mac.
- Detect published alpha updates by their version even when GitHub's pre-release checkbox is off. Continue to reject drafts, unpublished versions and other release channels.
- Open Browser directly without a project picker, keep navigation and URL-or-search entry in a compact toolbar, and put optional project-page discovery behind Local development pages. Share recent pages across project contexts, support the address shortcut from native pages, and offer a new-page action after a native tab closes. Preserve isolated browser storage and native page input.
- Allow focused browser pages to use Copy buttons, keep clipboard reads and device permissions blocked, and clear navigation failures when leaving a failed page. Explicit localhost addresses refer to the desktop computer even when Tot connects to a remote host; automatic project discovery keeps its host-locality checks.
- Refresh host metadata when Tot returns to the foreground or its event stream reconnects, so an already-open remote client does not keep displaying an old host version after an upgrade.

## 0.5.0-alpha.10 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.10](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.10) from `37df5e7670d11e2821d5ddeb2743824648cc9027` through [release preparation PR #77](https://github.com/hapwi/tot/pull/77). [Release workflow 39766592436](https://github.com/hapwi/tot/actions/runs/39766592436) passed Linux and Mac packaging, packaged asset verification, isolated host/backend startup checks and publication. All ten downloaded asset sizes and SHA-256 digests matched GitHub's asset records. Both manifests, ZIP integrity and embedded app/host identities, the Mac blockmap and archive SHA-512, Linux AppImage feed SHA-512 and checksum files, and the published installer matching the tagged source were verified.

This records publication only; no installed app/host update or service restart was performed. The preview snapshot timeout remains unresolved, and the native iPhone composer caret still needs live verification.

- Give Tot a read-only lookup of the same task states shown in the Tasks bar. Apply a requested change to an existing paused task without resuming its broader scope. Reuse the task identity, show temporary change activity, retain its pause afterward, and ask whether to continue or keep it paused. Preserve stops, decisions, exact worker evidence and completion gates.
- Keep unfinished development requests eligible for follow-through when a new question arrives during their continuation. Preserve blocked requests and avoid rearming from internal-only turns or replayed terminal history. Clarify Tot's current focus on heavy, local-first development workflows across T3 providers and parallel task-bound project threads.
- Run Linux/Mac release packaging only for release-tag pushes or explicit manual validation, instead of automatically packaging ordinary pull requests.
- Retain unfinished requests when messages overlap instead of treating one finished model turn as completion of every request. Reconcile each request once through the continuing conversation, preserve exact owners and stops, and keep blocked next steps across restarts without creating a thread per message.
- Download app updates directly from GitHub on Linux and Mac, using short-lived authorization URLs for private releases without relaying app files through the Tot host. Enable Linux differential downloads, keep verified Mac ZIP/block-map caches for downloading changed ranges, and fall back to a direct full download when reuse is unavailable. Keep exact platform/version checks and explicit Download / Install and restart actions, and show verification and unpacking separately. The first update from an older client uses its existing updater; private-release direct downloads require the updated host authorization endpoint.

## 0.5.0-alpha.9 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.9](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.9) from `da0d2724d462b0b35ffb49705abf11eda73096d3` through [PR #70](https://github.com/hapwi/tot/pull/70). [Release workflow 39747289906](https://github.com/hapwi/tot/actions/runs/39747289906) passed Linux and Mac packaging, isolated host/backend startup checks and publication, including fresh Mac host installation and reopening. All nine downloaded asset sizes and SHA-256 digests, both source manifests, the Linux updater feed (including its AppImage SHA-512) and the tagged installer were verified.

This records publication only; no installed app/host update, service restart or live task-state mutation was performed. Nine focused task-activity/resumption tests and the instructions-file generation test passed. The native iPhone caret remains unverified: the layout fix is based on the source, screenshot and controlled Chromium geometry checks. Keep Tot's generated instructions within their existing 12 KB bound with optional workflows enabled.

- Resume an explicitly authorized held task through its existing task identity, without requiring a historical worker result or replacing the task. Tot or a current worker can then contribute activity; unrelated holds, stops, decisions and completion checks are preserved.
- Keep the installed mobile app's document height stable when the keyboard opens to address a misplaced composer caret. A focused Chromium fixture verifies stable layout with a simulated safe-area inset; the native iPhone caret still needs confirmation.

## 0.5.0-alpha.8 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.8](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.8) from `c8812db87d25f200d2b420da910af75ed9d28ec9` through [PR #68](https://github.com/hapwi/tot/pull/68). [Release workflow 39742109749](https://github.com/hapwi/tot/actions/runs/39742109749) passed Linux and Mac packaging, isolated host/backend startup checks and publication. All nine downloaded asset sizes and SHA-256 digests, both source manifests, the Linux updater feed (including its AppImage SHA-512) and the tagged installer were verified.

This records publication only; no alpha.8 installation, service restart or live provider installation was performed. Provider editing and update interactions were checked with controlled desktop/mobile browser fixtures, not a new native app launch. Existing verified provider-account bindings are retained without copying credentials. Runtime self-diagnostics are excluded and deferred for discussion.

- Own provider configuration independently in Tot, keep existing settings and sign-ins, stop ongoing T3 settings mirroring, and rename the settings page to Providers.
- Show version-specific update notes without clipping ordinary changelog bullets, in a scrollable app/provider update popover.
- Make provider update notices compact, with tighter spacing, clearer hierarchy and smaller aligned actions. Keep a top-right circle-arrow update indicator visible for app or provider updates, even after dismissing the provider notice.

## 0.5.0-alpha.7 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.7](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.7) from `fb288494512f2f08edfdf80a60f175ad0a8e7005` through [PR #65](https://github.com/hapwi/tot/pull/65) and [release preparation PR #66](https://github.com/hapwi/tot/pull/66). [Release workflow 39739488680](https://github.com/hapwi/tot/actions/runs/39739488680) passed both platform packages, isolated host/backend startup checks and publication. All nine downloaded asset sizes and SHA-256 digests, both source manifests, the updater feed and the tagged installer were verified.

This records publication only; no alpha.7 app/host installation, service restart or provider installation was performed. Automatic provider checks were separately enabled on the authorized Linux host. The subsequent toast, header indicator and independent Providers settings changes are reserved for alpha.8.

- Update eligible providers together from the update notice or provider settings, keeping exact host/version targets and individual progress and failures. Preserve provider update-check defaults and saved choices during legacy chat setup.

## 0.5.0-alpha.6 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.6](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.6) from `17563ae67fe5b490911503fb8d967ce1a5a47470` through [PR #62](https://github.com/hapwi/tot/pull/62) and [release preparation PR #63](https://github.com/hapwi/tot/pull/63). [Release workflow 39735489213](https://github.com/hapwi/tot/actions/runs/39735489213) passed both platform packages, isolated host/backend startup checks and publication. All nine published asset sizes and SHA-256 digests, both source manifests, the Linux updater feed and the tagged installer were verified.

This records publication only. The installed Linux host/client and Mac client remain on alpha.5; no alpha.6 installation, service restart, live provider update or new worker-computer authorization was performed. Remote worker routing and reporting are supported, while host-side inspection of remote files, Git and shipment verification remains unavailable. The Mac replacement helper was previously exercised with the same alpha.5 release; an alpha.5-to-alpha.6 in-app upgrade has not been observed.

- Add authorized worker computers to the same Tot conversation, with a local-work switch for remote-only execution and environment-bound project routing and recovery.
- Offer provider update notices and instance settings for the selected Tot Chat host, with explicit update actions, native progress and preserved custom configuration.
- Add a compact desktop update control with release notes on hover, background checks and separate Download / Install and restart actions on Linux and supported Mac installations.
- Hide empty wake replies and use message-specific timeline estimates so thread history no longer shows blank gaps or repeated task labels.
- Show Back to bottom as soon as scrolling leaves the latest messages and avoid interrupting touch drags with redundant scroll writes or message renders.
- Keep the native chat cookie on same-origin paired requests so accepted messages can link to that device’s work area; other hosts still receive no browser cookies.
- Keep historical releases out of the cleanup backlog until cleanup is explicitly tracked; retain pending obligations for registered releases.
- Read worker histories using supported non-negative cursors, refresh cached project icons from T3 and export the Pebble project favicon.
- Keep companion mouths proportional and centred inside Settings choices; generic button icon sizing no longer enlarges the mouth SVG.

## 0.5.0-alpha.5 - 2026-10-22

Published [GitHub prerelease v0.5.0-alpha.5](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.5) from `28a6bb3e6d1a94c551f6d026d378d36e8e070625` through [release preparation PR #59](https://github.com/hapwi/tot/pull/59), including the merged chat, work-area, follow-through and companion changes through [PR #58](https://github.com/hapwi/tot/pull/58). [Release workflow 39723750599](https://github.com/hapwi/tot/actions/runs/39723750599) passed both platform packages, packaged client/host source checks, isolated host/backend smoke checks and publication.

Verified the annotated tag's source commit and all nine published assets' size/digest metadata. Downloaded manifests and checksum files match GitHub's digests and the archive/AppImage digests; both manifests identify the release source, the updater feed selects alpha.5, and the published installer matches the tagged source. Companion/theme contract tests passed 11/11, and focused browser fixtures covered old/new host choices, saves, rejection recovery, narrow layouts and the distinct Drop face. No full suite, lint or typecheck was rerun for release preparation.

Installed hosts and desktop apps were not updated or restarted. Publication does not establish activation or new-device pairing acceptance. Mac builds remain unsigned and require manual installation.

- Render Tot's conversation and composer directly, with compact activity, scoped drafts, saved prompts, attachments, task references and published visuals. Remove the framed chat application and its separate package.
- Send plain messages immediately with a saved pending receipt, allow typing the next draft without an acknowledgement spinner, steer active responses, and restore rejected text and attachments. Keep the "Tot is working" footer's footprint stable, with shimmer when motion is enabled.
- Restore replying to Tot messages with a compact, distinct single-line preview, a jump to its source and a short reference excerpt sent as context. Keep task references compact with open/remove actions and exact task/work references.
- Keep checkpoints and empty internal events out of chat activity. Show useful tool labels and running status in a compact expandable timeline.
- Restore Ctrl+S and Command+S to stash drafts with references and attachments. Preserve concurrent edits, show the saved-prompt count, and use compact previews and clear save/delete actions.
- Keep Tot's task bar current as its own working todo list, including direct work and unfinished next steps. Verified direct work can finish for its exact scope revision; worker, hold and shipment gates remain intact. Task rows use two compact lines with title, status, project, providers and one useful progress snippet.
- Stop retrying worker handoffs after Tot has accepted them and their result is visible. Keep tasks unfinished while a handoff still needs delivery, and classify old failed notifications for recovery or history. Reconcile shipment cleanup and thread settlement independently, keeping closeout open when any required step remains unresolved.
- Keep recurring routines in Tot's database and scheduler, with timezone-aware daily/weekday/interval schedules, durable run history, pause/resume and restart recovery. Tot manages them through `tot_routine`; each occurrence runs in Tot chat without creating T3 scheduled tasks.
- Choose a project once in a searchable picker, then use Files, Changes and Changelog within one work-area tab. Keep the workspace across views with a compact branch selector. Remove duplicate project labels, Notes and the separate Assignment launcher entry; preserve saved layouts and existing task links.
- Improve task detail with status, reason and next step first, a compact plan, threads and delivery, and collapsed request, evidence and technical details.
- Scroll overflowing work-area tabs with the mouse wheel, reveal selected/new tabs, and provide stable edge controls. Hide the composer by default in the full-screen work area, with an icon to restore it without losing the draft.
- Align chat and work-area header icon sizes and positions, keep the open/hide control in place, balance composer actions, and remove unwanted horizontal scrollbars from settings and provider navigation.
- Warm and retain project-change counts with aligned columns and quiet refreshes that preserve cached results on failure. Lazy-load project icons and syntax highlighting and compress development modules to reduce cold-load downloads.
- Show only connected model providers and readable model names, with the selected model shown as an active row rather than a checkmark or accent stripe.
- Open Settings from the top-left header and use grouped settings rows with instant saves. Show the existing T3 connection correctly, load settings data early, and give the agents popover compact two-line rows and a running count.
- Make Pebble the default companion and permanent app, favicon, installed-app and notification logo. Remove Knot; saved Knot choices become Pebble while retaining other preferences.
- Give companions blinking eyes and a small mouth over face-free artwork, gentle breathing and glances, and a settled working pose. Respect motion-off, reduced-motion and hidden-page states. Refine Loop, add a distinct upright teardrop-shaped Drop, and offer twelve colors in a compact swatch grid.
- Advertise the host's supported companion choices. Older hosts keep Pebble, Loop and the original four colors available; unsupported choices are disabled with a host-update explanation instead of failing and reverting.
- Match T3's compact 4:3 attachment thumbnails, reserve their loading space, reuse valid signed image URLs when scrolling, and retain original-image expansion. Keep the centered return-to-bottom control opaque in light and dark themes.

## 0.5.0-alpha.4 - 2026-10-21

Published [GitHub prerelease v0.5.0-alpha.4](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.4) from `05596b352c0febf4561ea6656b010124176d451d` through [PR #40](https://github.com/hapwi/tot/pull/40) and [release preparation PR #41](https://github.com/hapwi/tot/pull/41). [Release workflow 39623101187](https://github.com/hapwi/tot/actions/runs/39623101187) passed both platform packages and publication. All nine published asset sizes/digests and both client/host source identities were verified.

Installed the published Linux AppImage and Mac app, and upgraded the Linux host through its guarded installer with private backups. Both visible clients reported App alpha.4 and Host alpha.4 at the release source commit. The host retained its instance, conversation and worker environment identities. Linux now saves the existing local host role; Mac retains its remote origin and the exact secure HttpOnly device cookie. The sidebar was absent and the bottom-left settings control was present in both running clients. Both clients were reopened without temporary inspection flags. New-device pairing and changes to the existing Tailscale listener were not exercised.

- Remove the navigation sidebar. Put Settings in the bottom-left page popover with Routines and separate app/host versions, and organize settings into General, Appearance, Model, Connections and T3 Code.
- Replace downloaded device invitation files with private one-use pairing links in desktop and web clients. Add host-only Tailscale HTTPS setup, port-conflict protection and device revocation; keep same-host API requests authenticated after pairing.
- Show the regular T3 Code MCP address explicitly during new-host setup, accept its `/mcp` URL, and reuse the authorized connection across devices.
- Balance composer padding and reduce send/stop buttons to match the toolbar, including Tot’s embedded chat composer.

## 0.5.0-alpha.3 - 2026-10-21

Published [GitHub prerelease v0.5.0-alpha.3](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.3) from `0e967c2e0bc349c22d172d04fb68a1f70d211f00` through [PR #39](https://github.com/hapwi/tot/pull/39). [Release workflow 39617904024](https://github.com/hapwi/tot/actions/runs/39617904024) passed packaging and publication. This release excludes the later settings and device-pairing changes in PR #40.

- Show the running App (or Web app) version separately from the connected host version in the sidebar and connection settings. Connected devices can run different versions.
- A client connected to an existing host waits for it to recover instead of starting the host itself. Only the chosen host role manages its service.
- Stop a host restarted during upgrade preparation after reloading the replacement unit, and verify the running host's version and source commit before reporting activation complete.

## 0.5.0-alpha.2 - 2026-10-21

Published [GitHub prerelease v0.5.0-alpha.2](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.2) from `1f84ba4540e12c924f3dd7b1a4afe5ecc92626f6` through [PR #38](https://github.com/hapwi/tot/pull/38). [Release workflow 39613299887](https://github.com/hapwi/tot/actions/runs/39613299887) passed both packages and publication. All nine asset sizes and SHA-256 digests and both source manifests were verified.

The installed Linux alpha.1 AppImage checked for this release, downloaded it to 100%, and restarted through the in-app updater into a visible alpha.2 window. Its installed AppImage matches the published digest; the conversation services kept their PIDs during the client update. The Mac client was installed from the published unsigned download, retained its pairing and reconnected to the same conversation. The user confirmed the right-panel toggle closes with the proposed header styling; the published Mac app's header geometry was also checked.

Host activation exposed a reconnect race: an existing local client started the old host during installation. The unit selected alpha.2 while the process still ran alpha.1. An explicit service restart activated alpha.2; the running API version/source and unchanged instance were then confirmed. Project changes subsequently returned 200 from the Mac with six available projects and no permission error. Prevention of this activation race is tracked under Unreleased. No provider turn or browser-download Gatekeeper quarantine flow was tested.

- Align the Mac traffic lights, sidebar trigger and panel controls on T3's 52px header row. Keep the sidebar trigger beside the lights when the sidebar opens.
- Keep the Mac window drag region clear of the embedded right-panel toggle so the panel can close.
- Allow approved devices to read the Project changes inventory, while retaining approval and read-only method checks.

## 0.5.0-alpha.1 - 2026-10-21

Published [GitHub prerelease v0.5.0-alpha.1](https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.1) from `06f93f2884e668a7285dc900fb8553a8962e1f40` through [PR #36](https://github.com/hapwi/tot/pull/36). The annotated tag, published release and all nine asset sizes/SHA-256 digests were verified. [Release workflow 39605836317](https://github.com/hapwi/tot/actions/runs/39605836317) passed both platform packages and isolated host installation checks.

Installed the published Linux client and adopted the existing Linux host into its immutable release directory. Both services are active, with the original instance, chat and worker IDs retained. Remote requests without device approval, including a loopback Host-header spoof through Tailscale Serve, returned 401. Installed the published Mac client and confirmed it retained its secure pairing cookie and reconnected to the same Linux conversation without onboarding or creating a Mac host. The actual Mac window has matching frame/content bounds and the injected drag/no-drag header styling; native dragging and visual traffic-light alignment were not exercised. No provider turn or browser-download Gatekeeper quarantine flow was tested.

Unsigned Mac downloads remain the selected policy: Mac updates offer the release for manual installation. Linux AppImage clients retain in-app download and restart updates. T3 uses the same electron-updater mechanism; its Mac installation path requires signing, which is not configured for Tot.

- Preserve the running backend's ownership lock while backing up and restoring durable conversation databases during existing-host adoption.
- Keep the desktop app open after onboarding connects to an existing Tot host. Previously, closing the connection window could quit Tot before its main window opened.
- Align the resting composer’s attachment and send buttons with the input text, while retaining the expanded footer spacing and touch targets.
- Remove the gray macOS title bar from Tot's main window. The traffic lights now sit in the floating header row, as in T3; the header controls and sidebar move clear of them, and the header strip drags the window. Linux, browser and PWA styling are unchanged.

## 0.4.0-alpha.10 - 2026-10-21

Published [GitHub prerelease v0.4.0-alpha.10](https://github.com/hapwi/tot/releases/tag/v0.4.0-alpha.10) from `d5877e68b2f44eca7be4021c9017d5be07ccb15e` through [PR #35](https://github.com/hapwi/tot/pull/35). The annotated tag, published release and all nine asset sizes/SHA-256 digests were verified. [Release workflow 39600501221](https://github.com/hapwi/tot/actions/runs/39600501221) passed both platform packages, isolated host/backend startup and Mac LaunchAgent installation/reopening.

The Linux AppImage client was installed from these published assets. Existing-host activation then failed while backing up the native ownership lock; rollback restored the original conversation service and retained the same instance, chat and worker IDs. The 0.5.0-alpha.1 candidate addresses this adoption failure. User Mac Gatekeeper acceptance is not established by CI or checksum verification.

- Publish exact-version Linux AppImage and Apple Silicon Mac Electron downloads through GitHub Releases. Linux AppImage clients can check, download and restart to update; unsigned Mac clients show release downloads for manual installation.
- Choose Host on this computer or Connect to existing Tot on Linux and Mac. Package clean host program files separately from private state, retain existing host/pairing choices across app updates, and preserve the current Linux instance through a guarded host installation with private backups.
- Keep new hosts local by default. Explicit private HTTPS access uses one-time, revocable device invitations; remote clients retain their selected host and use its existing conversation without creating a replacement host.
- Bundle Tot's interface and pinned T3 client in desktop apps, with authenticated data and execution connected to the selected existing Tot host. Fall back to the host's matching interface when builds differ, preserve redirect and origin guards, and verify packaged client build provenance. Linux, Mac and phone/web access continue sharing that host's conversation; environment-owned browser tabs retain T3's remote streaming behavior.
- Keep T3's native plan checklist out of Tot's main composer so only Tot's task bar appears.

## 0.4.0-alpha.9 - 2026-10-21

Delivered through [PR #30](https://github.com/hapwi/tot/pull/30) at `e0d4ac0a59cfbd8262ebf713d029063762665f3c`, including the merged changes through `6d977a573413c0a4511b3c333a62f74204719286`. The remote default branch and package version were verified before this entry was recorded. README/artwork drafts, held README and native iPhone/Mac work remain excluded. This follows the manifest/changelog source-release process; it publishes no tags or installer assets.

Focused delivery, recovery, lifecycle and follow-through checks passed during implementation. Release metadata versions match. Live browser refresh/reply checks passed; short local idle samples fell from about 24% to 8% of one CPU core, and collected heap stayed stable across 50 state-read/reconnect cycles. These samples do not establish long-term leak-free behavior. No full suite, build, lint or typecheck was rerun for release metadata.

- Keep ordered follow-through from decoding historical prompts to find the latest user input, share task assessment reads, and skip report reconciliation until persisted state changes.

- Read the native conversation once per report-recovery pass instead of once for every historical accepted report, and skip reads for retries whose backoff has not elapsed.

- Reuse unchanged task and worker observation views, invalidate them on writes and rollback, and limit idle recovery reads to unfinished work, missing results, pending stops and unsent guidance.

- Share one task-lifecycle read across each PR and timer recovery pass instead of reloading task history for every saved item.

- Bound queued browser events to 8 MiB per connection, close stalled streams for snapshot recovery, and release client references on response closure.
- Keep worker cursor/progress traffic from launching full recovery and task projection when no result, question or status changed.

- Skip historical message scans when no prepared worker report needs reconciliation, removing repeated idle CPU spikes.

- Show the coordinator's applied instruction identity without regenerating its prompt while displaying status.

- Keep streaming bookkeeping from rebuilding the whole task and connection view, and avoid rewriting unchanged coordinator sessions.

- Reduce repeated task-history scans when showing connection status and generating instructions. Keep worker briefs readable, preserve read-only scopes, explain how workers find their reporting identity, and have Tot summarize results in plain language.

- Silently acknowledge exact worker results already shown and assessed, keeping unseen reports and questions pending. Attribute native results plainly, reuse local image copies on retries, and support opt-in handoff phase/RPC timing.

- Receive worker reports and handoffs through a private Tot interface, with durable receipts, native completion confirmation and recovery after interruptions.
- Follow task-owned timers, explicitly linked pull requests and provider budget resets while preserving manual holds and stops. Show genuine activity when Tot works directly or one worker advances several tasks.
- Keep Tot's factual messages, including generated images, at their real place in the conversation after newer provider output, and let Tot attach images it made as native assistant attachments without worker proof.
- Show worker proof as native attachments and deliver actionable notifications with device focus, preferences and duplicate suppression.
- Answer questions directly, recommend useful next steps and continue already-authorized work without repeated confirmation. Align the collapsed composer's footer controls with T3's spacing.

- Recognize T3's verified native usage-limit auto-resume as the same unfinished assignment, keeping its original acceptance and stop guards so Tot can observe and continue the resumed worker.

- Sync Stash across desktop, browser and phone through shared instance storage, preserving existing saved drafts and keeping offline or rejected entries on their original device.

- Release continuation checkout locks from workers whose native thread is settled, even after a failed or interrupted run or a removed worktree, while active, queued, pending-input and unverified writers stay protected. Let Tot audit a retained cleanup release for a task the user names in the current request without a new owner worker.

- Verify already-absent cleanup for exact idle failed or interrupted historical owners, and reconcile retained completion from original and later completed results without changing acceptance.

- Keep T3 workers focused on implementation and checks, with exact source handoffs. Tot owns task tracking, commits, PRs, merges, app updates/releases and guarded local/remote cleanup under user authority.

- Reconcile retained task completion from exact native results without transferring execution ownership, release finished checkout writers independently of task assessment, and verify coordinator-performed cleanup without deleting paths or refs.

- Track direct Tot work on its exact task independently of Agents, retain canonical task titles, and preserve held-task history when an explicitly resumed task receives a fresh worker.
- Keep verified implementation delivery separate from canonical shipment cleanup, with exact terminal evidence for reconciled owners that completed later turns.

- Copy displayed images through their existing cached asset URL when access is confirmed, with an authorized fresh-link fallback; retain the original PNG bytes and original-download behavior.
- Keep queued project-icon requests with their original machine when switching paired machines, so another machine's icon cannot enter the original cache.
- Close the Agents popover with Escape while focus is inside the conversation iframe, respecting keys already handled by the conversation.
- Reuse verified original task scope for peer-handoff recovery without asking the user to restate authorization or type internal thread IDs.
- Allow an unfinished worker to continue after explicitly inspected peer handoffs, retaining the original accepted run and verifying every peer message, scope, stop, pending-decision and permission gate before a new native send.
- Keep a prepared worker brief bound to its accepted request and focused track when unrelated inputs arrive before dispatch or acceptance; reject stale or ambiguous prepared sources instead of assigning their work to the newest message.
- Initialize Hapstack at the worker boundary once per accepted configuration, keeping follow-up briefs free of the full workflow block and carrying a pinned recovery reference for fresh provider contexts.
- Recover Tot's guarded controls after replaying a task-linked steering message, preserving its exact accepted content and active conversation identity.
- Attach a task to the current draft when selecting it; keep details on the task attachment. Move saved drafts into the existing composer toolbar without a separate Stash row.
- Remove the redundant running dot from the Agents control; its provider icons, count and popover are unchanged.
- Show the canonical task, friendly name and truthful working status inline on assistant replies that start, update or report its work, without requiring a task attachment.
- Make the right-panel tabs switchable and closable again: the transparent work-area header no longer intercepts their clicks.
- Keep stashed-draft previews free of raw image context links.
- Redesign the Tasks bar as a Tot-managed status view: title first, then status, project and provider icons on one quiet line, with a reason only where a task needs attention. It adds no task removal or dismissal.
- Match the Agents trigger to its neighboring header controls and show the selected task reference as a compact removable chip; removing it detaches only the draft reference.
- Stop adding colored emoji to Tot's generated task reports: they now lead with a plain **Done**, **Blocked** or similar line and leave the task name and live state to the inline task context. Older saved reports are shown with the same plain lead-in without changing their stored text, and the browser appearance menu marks its selection with a real icon.
- Load an opened agent thread without waiting for the browser tab to be visible, and end a stalled read with a retryable message instead of an endless spinner.
- Show project icons in the Tasks bar, sidebar and task views as soon as they are displayed: icons are prefetched once discovery lists them, cached per project and file, and keep a fixed box so nothing shifts. Missing icons fall back to the folder icon.
- Match the right-panel expand and sidebar controls to the neighboring Agents and Changes controls in size, icon scale and alignment.
- Close the Agents popover when clicking or tapping in the conversation, not only in the surrounding shell.
- Keep a selected task reference with the message it was sent with: the draft chip clears when the send starts and returns if the send fails, a later plain message in the same run no longer shows or inherits the task, and the reference chip is a compact pill.
- Let a completed successor that continued past its recorded run receive superseded scope, so an interrupted predecessor can be retired with verified successor evidence without marking its run complete.

## 0.4.0-alpha.8 - 2026-10-20

Delivered through [PR #10](https://github.com/hapwi/tot/pull/10) at `d3a042eb8371a6a4bcb7ed8d72f9c88eca36771a`, preserving the integrated head `7b2f596400bcdda9c8c86c09cf43c4de24a0fea9`. README and artwork drafts, native iPhone/Mac work and the isolated development setup remain excluded. Managed cleanup and local installation are separate from this verified source delivery. This shipment publishes no tags or GitHub Release assets.

- Maintain the companion backend, desktop, browser, tooling and tests in strict TypeScript, with integrated lint, type and formatting checks for the native chat extensions.

- Recover the same accepted worker through a verified server restart followed by a native user continuation, without sending another turn or bypassing explicit stops.

- Let assessed finished tasks leave the list after two minutes even when an older worker notification still needs delivery reconciliation.

- Reconnect the Linux desktop after a service restart without reloading a healthy conversation page or disturbing its draft and scroll.

- Keep older fingerprinted shell assets available through updates so open windows can load their existing code without a forced reload.

- Upgrade the exact Tot-managed Linux service entry to the TypeScript runtime with a private backup, preserving custom units and the running service.

- Keep native follow-up actions available and reopen closed Tot work panels with their original resource and title.

- Retain accepted worker ownership through temporary status-read failures so task verification can recover.

- Save work and project notes by their stable IDs regardless of record-field order, preserving stored fields omitted from an update.

- Keep task and preview navigation consistent during UI updates, retain streaming code colors, and stop native layout listeners when their frame closes.

- Keep exact worker destinations in Agents with their authorized project, provider/model and run metadata, while retaining the persistent coordinator destination and client-window binding.

- Verify an undelivered worker report retry through its original coordinator backend, including after a backend switch.

- Allow a verified fresh-source chat handoff to activate without a prior native session ID, while preserving the exact target conversation, saved history and uncertainty gates.

- Bind the ordered task owner after confirmed project routing, preserving the native acceptance result and uncertain-send gates.

- Keep a newly accepted task owner when prerequisite checks overlap its binding. Follow-through rechecks the complete saved plan before recording another continuation.
- Persist focused task ownership and one-off follow-through across restarts, reuse related owners, isolate concurrent writers, distinguish budget waits from manual holds, and show blockers alongside live activity. Keep routine delivery separate from combined test builds and verified releases.
- Keep routine worker reports focused on status and results. Open workers from Agents in the existing in-app work area instead of an external-looking chat footer.
- Deliver generated assistant images as owned inline attachments in the public conversation, with persisted metadata and native signed image previews. Keep ordinary download links as links.
- Keep stash inside the composer without a reserved empty banner, and attach Tasks even while a background window is not painting.

- Keep Tasks above the composer and move running agents, input requests and worker controls into the top-right popover. Show canonical task details, project/provider identity, independent blockers and active spinners, with brief finished-task retention.
- Add removable task references inside the native composer and compact task context beside sent messages and replies. Preserve drafts through panel navigation, clock updates and stale-client notices, and keep public progress outside collapsed work.

- Keep the Tot browser focused on its persistent conversation, with project and new-conversation creation reserved for the separate T3 work environment.

## 0.4.0-alpha.7 - 2026-10-20

Delivered through [PR #9](https://github.com/hapwi/tot/pull/9) at `51d1dbf5c9923f9cb6eab19000c788a0f94056cd`. Claude's unfinished task-detail/reference UI, held README work, native iPhone app and isolated development setup are excluded. Managed worktree cleanup remains a separate unfinished obligation. This source shipment publishes no tags or GitHub Release assets.

- Reconcile task delivery, verified shipment, remaining cleanup and explicit holds durably across restarts. Preserve original projects, thread and PR associations when task scope changes.
- Treat assessed routine delivery as done and reserve user review for a named unresolved check or decision. Keep unknown release targets Unreleased and verify exact contribution coverage against shipped commits.

- Stop the desktop app from showing "Tot could not connect" while the service is busy or restarting. A slow service no longer counts as unavailable, and a service restart now takes a few seconds instead of 90.
- Stop the desktop app and the embedded chat from reloading on their own. A slow service check no longer reloads the desktop window, the service no longer stalls for seconds while it rechecks unfinished work, and an open chat keeps loading files from the build it started with after a newer build is installed.
- Add a compact Tasks list above the composer. It shows each piece of requested T3 work once, with its project and a plain state: Needs your input, Working, Checking result, Ready to test, Blocked, On hold, Done or Shipped. Ordinary questions are left out, and finished work folds away. Select a task to open it.
- Remove Assignments from the sidebar. Tasks, worker reports and the agent bar now open that work.
- Make worker updates read as short replies: state, project, task, a quote of your original request, a plain summary and one link to the worker thread. Updates no longer show request IDs, internal status codes or long request excerpts.
- Keep the desktop Send and Stop button at T3's compact size. Phones and touch screens keep the larger touch target.
- Keep worker reports tied to their original project and request through interleaving, steering and restarts. Keep assessed outcomes, user acceptance and shipment separate.
- Retain a terminal worker recheck when its completion first surfaces a pending question, so resolving that question cannot swallow the completion report. Preserve visible-delivery acknowledgement and request-scoped deduplication, including existing pending reports.
- Recover oversized worker snapshots through bounded reads of exact accepted T3 runs instead of repeatedly disconnecting and missing their results. Keep the native stream cursor unchanged.
- Let the embedded conversation fit Tot's viewport without adding T3's standalone top safe-area inset a second time. Preserve the visual viewport's height during keyboard pan and refresh layout and theme backgrounds on app resume.
- In the installed iPhone app, extend the page while the keyboard is closed, so the resting composer and Send button are no longer cut off a status-bar height above the bottom of the screen. Safari and the keyboard-open layout are unchanged.
- Keep the image viewer and the file-drop outline inside the status-bar and home-indicator safe areas, and let open conversation dialogs cover Tot's floating header instead of sitting beneath its buttons.
- Start on the themed background instead of gray placeholders, and show the conversation frame only once its own page has loaded, removing an intermittent blank frame during startup.
- Use T3's smaller attachment remove button on phones; touch devices keep a 44px hit area.
- Keep a sent message linked to the window that sent it after the phone suspends the page, instead of reporting it as belonging to an earlier Tot window. A different window still cannot take over the assignment, and no warning appears while the assignment's own window is connected.
- Show a failed work-area link for a sent message as one dismissible toast below the header, with Retry link for connection failures or Open assignment when another window owns it, in place of the red paragraph under the composer.
- Join reconnecting, syncing and task banners to the agent bar as one aligned stack above the composer.
- Physical iPhone testing of these corrections is pending.

## 0.4.0-alpha.6 - 2026-10-19

Delivered through [PR #7](https://github.com/hapwi/tot/pull/7) at `77e6f69e3edf2102ad3c23a77ee347b2d2ba9483`, with the chat-startup correction through [PR #8](https://github.com/hapwi/tot/pull/8) at `5764b44d0e28868ed4682b5d3b166cedd5ddeaa7`. Shipment, native thread settlement, and worktree/branch cleanup remain separate outcomes. Managed worktree removal remains blocked where the connected T3 API lacks a scoped guarded lifecycle. This source shipment supplies no new installers or release assets.

- Keep the mobile composer and Send/Stop controls within the visible viewport when keyboard transitions leave a pan offset. Share the shell’s effective home-indicator inset with the embedded conversation.
- Retain post-shipment cleanup as required work with exact implementation owners, separate branch outcomes, and persistent blockers. Report a missing scoped managed-cleanup capability without substituting a global sweep or deleting shared history.
- Retry deferred shipment-thread settlement when the accepted assignment finishes, including completion during an earlier verification. Preserve pins, keep-active controls, pending input and background work, and report settlement separately from delivery and cleanup.
- Keep chat startup within its supported instruction bound when managed workflows and saved task order are enabled.

## 0.4.0-alpha.5 - 2026-10-19

- Keep the agent dock visible above the composer on desktop and phone layouts, with full-width native connection banners.
- Keep image thumbnails and removal controls inside the composer, preserve image proportions, and fit attachments and longer drafts within the phone viewport.
- Share keyboard state with the conversation so the composer adjusts its bottom safe-area spacing.
- Restore automatic Hapstack startup and six-hour update checks while keeping active tasks on their recorded workflow bundle.
- Keep conversation startup available with large saved task summaries while preserving task details and approval gates.
- Remove custom assignment, result, PR, shipment and preview cards. Retain native messages, attachments, inline visualizations, the agent bar and pending input.

## 0.4.0-alpha.4 - 2026-10-19

Delivered through [PR #4](https://github.com/hapwi/tot/pull/4) at `cc3d4c5feabc386e3f6e02e304b8e4c85d998a5a`. The startup recovery correction was delivered through [PR #5](https://github.com/hapwi/tot/pull/5) at `ddf75d40f50cab621effc8882c6ecc573fcfa6bc`. Verified the remote default branch and package version after merge. README redesign, isolated development setup, installers and the separate Hapstack update are excluded. Physical iPhone push/icon behavior remains unverified. Existing-installation activation is tracked separately from source shipment.

- Keep Tot's composer compact with a one-line editor that grows with longer drafts, smaller touch controls and less bottom spacing. The collapsed action can stop a running response, send a draft or resume the conversation using the existing action guards. Show current mode and access in desktop composer settings and mark nondefault settings on phones.
- Make worker questions readable on phones with wrapping choices, fixed actions and independent question scrolling. Accept typed answers, choices or choices with an explanation when custom text is allowed. Preserve draft answers after errors and keep question forms separate from the main draft. Remove the redundant success notice while retaining sending, error and resolved-elsewhere status.
- Keep interleaved project requests independently owned. Persist task order, deferred scope, finish requirements and continuation gates. Verify prerequisites against accepted worker results and shipment receipts before continuing authorized work or asking once whether to proceed. Preserve explicit stops and approval gates.
- Use the existing settings-key index when recovering worker reports so replaying saved messages does not block conversation startup.
- Keep pending review, input, result and progress reports until their complete visible reply is saved. Reconcile saved replies after restart and keep reviews as recommendations.
- Preserve an explicitly pinned Hapstack bundle during startup and update checks.
- Use an explicitly known release target in worker thread titles and agent labels, including the opened thread view. Preserve explicit versions and avoid duplicate prefixes or invented targets.
- Support HEAD requests for public PWA pages, manifests and Tot icons while preserving API and OAuth method gates. This corrects an observed HTTP 405 response; the iPhone Add to Home Screen monogram cause remains unconfirmed.

## 0.4.0-alpha.3 - 2026-10-19

Delivered through [PR #3](https://github.com/hapwi/tot/pull/3) at `4465219a5095601a540714dc54e452fc5f9e83c0`. Verified the remote default branch and package version after merge. Held README work, private host configuration and deferred dev-environment work are excluded. This source shipment publishes no installers, tags or GitHub Release assets.

- Add opt-in per-device PWA notifications for project workers finishing, errors and verified requests for input. Add authenticated subscription controls, private notification text, durable event deduplication, expired-subscription cleanup and exact worker navigation. Host VAPID setup and a device opt-in are required.
- Use the existing Tot logo for Apple touch-icon fallback URLs and share the branded PWA manifest with the embedded client. Preserve dark and light launch metadata. Existing iPhone installations may retain their cached icon until added to the Home Screen again.

## 0.4.0-alpha.2 - 2026-10-19

Delivered through [PR #2](https://github.com/hapwi/tot/pull/2) at `63bdd600695769aa16bea9d2d35644903b3c2d76`. Verified the remote default branch and package version after merge. README work and demo assets are excluded. This source shipment does not publish installers or update running services.

- Remove personal host defaults and onboarding examples. Keep provider execution settings on a verified host, explain one-time Tot host provisioning, and derive the chat gateway from the configured Tot port. Authorized clients reuse the host's conversation and T3 connection.
- Paint the saved or system theme before the app loads and use matching dark or light PWA launch metadata. Installed PWAs may need to refresh their cached OS launch metadata.
- Keep verified completion ownership available for shipment receipt recording and exact work inspection in the same live Tot Chat control run. Preserve mutation, stop, environment and settlement guards.

## 0.4.0-alpha.1 - 2026-10-19

Delivered through [PR #1](https://github.com/hapwi/tot/pull/1) at `df98eb5a5964d701f380b37dc8479ebb8f61f6d8`. The held README redesign and demo assets are excluded.

- Default future Tot releases to `BASE-alpha.N` until the user changes the policy. Keep package metadata, generated runtime identities and development artifact names aligned, without relabelling historical deliveries.

- Focus the mobile composer's existing text input during the tap that expands it, allowing immediate typing without a second tap. Preserve draft text, attachments and Send guards.

- Send no longer gets stuck disabled with a spinner after a delivered message when Tot starts a background worker-update turn.
- Work-area tabs in Tot's conversation panel close properly and are no longer reopened. Closing a tab removes only that view; it never stops the worker or touches project files.
- Worker threads in the side panel no longer reload and lose their scroll position when new replies or the agent dock appear in the main conversation.
- The floating corner buttons now match the size of T3's native panel controls.
- The Tot companion stays centered over the conversation column as the right panel opens, closes or resizes.
- Side-panel worker threads show just the title at the top, with provider, model and project in the bottom bar. The placeholder "?" icon and "Workspace" label are gone.

- Let messages scroll behind the floating Tot header without a full-width cutoff; omit empty assistant rows produced by internal worker notifications while retaining their activity evidence.

- Keep the centered Tot companion’s blur local and float the corner controls independently, without an opaque full-width chat header.

- Open the persistent native conversation before loading assignments, worker history and project metadata; restore work areas in the background without changing the conversation or provider settings.

- Open native chat from a compact harness snapshot instead of downloading duplicate native chat/setup history. Negotiate gzip for complete JSON and client assets, and use revisioned event-stream handshakes to avoid a second startup snapshot. Preserve full work details, legacy clients and genuine loading/error states.
- Hide the model/settings strip while Tot’s composer is compact, remove redundant Steer transcript labels, and dismiss Project changes when clicking back into the embedded conversation.

- Use T3’s native work-area panel, tabs and surface chooser in the main conversation, with Changelog in place of Device. Open live previews through its native Browser surface; keep cross-instance project/worktree review bindings. Hide the internal workspace setup menu and show clean non-Git project states.
- Link accepted native messages using T3’s actual message identifier, validate it before SQLite access, and offer a link-only recovery action on partial failure. Resolve the main conversation’s Steer default before native dispatch, preserving explicit queueing and compaction guards. Use an icon for Reply and avoid counting the native header twice above the transcript.
- Use “Ask Tot anything” in the main composer and attach the agent tray through T3’s native banner dock only while a regular T3 worker run is executing. Keep pending questions separate and reserve no empty agent row.
- Keep one companion during reload instead of a second embedded splash logo/spinner, and dock the agent bar above the native composer border. Preserve accessible loading and real connection errors.

- Keep worker wakeups as internal auditable system notifications, coalesce duplicate run results, and skip routine waiting/no-change coordinator turns. Preserve useful assistant updates without raw transport rows, monitoring timer folds or a chat minimap. Show actual worker questions in the native conversation and answer through exact pending-request identities with uncertain-answer holds.
- Add compact worker-result Markdown previews opening the accepted worker’s verified worktree inside Tot, including relative Markdown/HTML image references and explicit unavailable states. Preserve PR cards, diffs, Changelog and native visualizations.
- Settle verified shipped workers through T3’s native lifecycle only after terminal-result, pending-input, queue, newer-run and unfinished-scope checks. Record the settlement acknowledgement separately; settlement failure preserves the shipment receipt and never cleans up worktrees or branches.

- Deliver the verified app-managed Hapstack pin and entry automatically through the backend provider policy and native worker briefs. Keep active tasks on their accepted pin, suppress optional workflow context when Off, refresh idle sessions after verified managed updates, and expose the last successful check separately from a failed or stale update attempt.

- Keep T3's completed work durations, while excluding the transient Tot timer before timeline virtualization so ordinary replies do not reserve a disappearing row. Restore first-tap composer focus, High reasoning defaults, the settings gear and an effective Hapstack control; steer active replies by default.
- Restore the existing agent tray, accepted-goal progress, PR and verified shipment cards in the native conversation. Retain regular worker work areas and Changelog, connect native inputs to their originating window, and route Tot browser/HTML tools through its own native session, with native responsive visualization guidance and persistent T3 HTML attachments. Never forward visual tools to an unbound regular-T3 caller. Preserve sidebar/work-area shortcuts outside editable fields.
- Reserve space below the centered companion so earlier-turn controls and messages remain readable, with a slightly larger bold name. Hide the main Tot conversation's project breadcrumb, project settings, workspace setup, fork and prompt-link controls while retaining ordinary worker controls. Add Reply through T3's citation context and a project changes menu listing authorized checkouts only when additions or deletions are nonzero.
- Reconcile unfinished worker ownership through a verified contiguous chain of user-started runs, including provider switches, with original ownership evidence and all stop/environment/settlement guards intact. Keep native send acceptance and idempotency receipts.
- Generate provider compatibility files from the same backend-owned Tot instructions supplied through native Codex, Claude and ACP runtime channels. Preserve project instruction files and user guidance, refresh at idle boundaries, remove Claude's remaining fixed tool restriction, and add concise synthesized developer briefs plus intent-aware, copyable deliverable formatting.

- Run the conversation in the matching pinned T3 web client: its composer, optimistic messages, dispatch/steering, attachments, stream projection, timeline, activity, model picker and errors. Tot observes accepted native messages for durable ownership without submitting a second copy. Keep the centered Tot companion and localized blur, and restore Tot's charcoal palette across the thread, composer, sidebar and work area instead of forcing only the chat to black.
- Expose the connected regular T3 instance's actual MCP tools alongside Tot's memory, ownership and result-card tools. Inherit the exact selected model/options for external launches without a project default, retain acceptance receipts and original assignment owners, and preserve source, stop and permission gates. Restore the native provider tools and selected runtime policy in Tot's isolated T3 instance.
- Restore inline PR and verified shipment cards in the native transcript. Tot can explicitly show recorded cards with `tot_show_results`; native PR reads attach actual returned references. A displayed PR never establishes a shipped release.
- Deliver Tot's bounded identity through T3's shared runtime-instruction path for Cursor and ACP providers as well as the existing Codex/Claude paths, without replacing provider base policy.
- Let Tot inspect newer runs in an accepted worker thread after provider switches through T3's paginated thread reader. Keep original-run ownership and completion evidence distinct, and clarify Tot's own conversation versus its worker threads in its persistent instructions.
- Use connected T3 provider instance settings when refreshing Tot's native catalog, including Cursor, Grok and custom models, without a second setup or changing the chosen model. Keep existing CLI logins and defer provider configuration changes until Tot is idle.
- Reuse T3's persistent provider-account binding on a verified same-host connection, including Cursor's SDK login, without copying tokens. Keep Tot's server authorization isolated and subscribe to T3's native provider-status stream so completed authentication checks reach the picker.
- Clear live working/Stop state when the native run ends and measure elapsed work from the native run start instead of an old request's creation time.
- Keep streaming replies near the composer without moving new turns to the top or reserving an empty viewport. Remove the working-row divider and redundant Sending/Starting transcript labels; retain elapsed working time, real queued state, composer submission feedback and manual scroll position. Display steered activity once while live updates hand off to saved history.
- Run Tot's chat on its own backend's thread stream. Run starts, streaming replies and Thinking/tool activity go from Tot's backend straight to the browser with no database write or state rebuild in between. The send button turns into Stop as soon as the backend starts the run. Stream bookkeeping no longer rebuilds the whole state on every event, and state updates skip the unused saved-prompt column.
- Show Tot's thinking as soon as the model starts. Tot Chat had turned off Codex reasoning summaries, so nothing appeared until the reply arrived. Reasoning text still never reaches Tot's feed. Apply a new work item from the live delta instead of re-reading the full state snapshot after each send.
- Send delegated work as the brief alone, without the generated assignment/history preamble. Ask Tot to write short, developer-style briefs that do not repeat its persona or policies. Ownership and safety checks still run in the route.
- Redesign assignment cards: a short task title (from Tot's progress or the worker thread instead of your raw message), a status line, real progress and next steps only when recorded, plus Open worker thread, View assignment and organized details. The sidebar uses the same titles.

- Strengthen Tot's identity, model awareness, project-routing and completion instructions. Deliver bounded application context to newer Codex models, and give Claude the same Tot identity and scoped tools while keeping project execution in regular T3.
- Preserve durable preferences from steering messages with their exact user-message evidence. Apply verified project outcome assessments when native runs finish, and return bounded, credential-redacted tool failure reasons to Tot.

- Forward the model-picker popup trigger’s click handlers and ref to its real button so the model menu opens. Keep model locks tied to Tot’s own thread state and close the menu when a turn locks selection. Never fall back to project-worker controls while the Tot session is loading.

- Retire the composer’s local send state when that exact message or steer receives a native run acknowledgement, independently of the HTTP response. Keep submission busy through the receipt-to-run gap, and derive working/Stop controls from Tot’s own active thread instead of unrelated worker activity.

- Read worker activity with T3’s supported thread-read arguments and filter the returned items to the accepted run, instead of sending an unsupported runId argument.

- Keep ordinary chat turns out of assignment links, lists and project activity. Show assignments only for recorded project goals or accepted worker work, with related corrections grouped under their existing goal.

- Queue worker notifications using the supported Tot Chat dispatch mode and include their event context in the provider input. Surface provider startup failures from public error events. Reconcile the exact rejected notification receipt before retrying with a corrected command, preserving uncertain deliveries and conversation history. Follow T3’s inline error work-log pattern instead of keeping historical failures above the composer as connection warnings.

- Revalidate browser app files on refresh so the shared HTTPS client loads the current local build.

- End the send-button spinner when submission finishes, and keep one steady working label through startup without the delayed text entrance animation.

- Keep the composer compact when focused and grow its height only as the draft needs more lines.

- Show sending and startup activity immediately in chat and the composer, including the gap after send acceptance and before live run updates. Remove routine Sent receipts while preserving unconfirmed-send warnings. Group consecutive tool activity into expandable compact rows with readable labels and visible failures.

- Fixed Tot Chat rejecting valid context and routing calls by signing and validating the actual provider runtime session separately from the MCP credential ID. Existing failed activity remains historical.

- Fixed the Tot Chat Codex read-only policy rejecting its own validated MCP tools before they reached the gateway. Explicit approval is limited to the existing named Tot tools; source, stop, route and worker permission checks remain enforced.
- Clarified direct replies for ordinary conversation without turn-start context lookups, and removed the redundant original-request chip from native Tot Chat replies. Kept the selected model/reasoning effort and genuine message history unchanged.

- Sent normal follow-up messages directly into the active Tot Chat turn with native steering, including attachments and durable acceptance identities. Kept late completed-turn handling in T3 and retained stopped or uncertain deliveries without silently replaying them.
- Matched T3's non-blocking message-question semantics, so an optional question does not block chat or project-routing tools. Preserved actual blocking permission and question gates.
- Made Tot a project coordinator: implementation uses validated MCP routes to regular T3 Code workers. Disabled shell and native child agents in Tot's own Codex session and applied read-only local execution; worker access and the selected model remain separate.
- Added an idle, app-validated update path for the existing Tot Chat service that preserves its environment, native conversation, questions, history and stream cursor.
- Rendered Tot Chat's public tool activity and thinking status inline with assistant replies, using the T3 work-log rows. Removed quote styling from assistant commentary while retaining the existing user-message layout.
- Restored the no-em-dash writing preference in the instructions generated for Tot Chat and native provider sessions.
- Added Connections host/device controls showing the Linux execution host and its private HTTPS address. Kept remote clients on the same Linux conversation; host-only invitations and revocation reuse existing scoped device pairing without exposing backend listeners.

- Retained old worker notifications as history across cutover, without waking historical backlog. New Tot Chat routes keep their direct worker completion notifications.
- Added Tot Chat with its own backend, isolated service, provider catalog, native conversation and streaming. Kept normal T3 Code separate for projects and workers, so disconnected project access does not disable chat.
- Sent genuine user text directly through T3 message dispatch with compact Tot Bot instructions, on-demand scoped context and sanitized event delivery. Added explicit legacy/native/Tot-Chat namespaces, exact-source offline handoff, retained history/cursors and guarded migration controls.

- Made Tot's ongoing native conversation answer directly without mandatory per-message context fetches. Kept optional project tools separate from ordinary chat and refreshed bounded identity/guidance instructions at the next idle session boundary.
- Kept configured Tot-owned chat available without T3 connection/discovery, including local attachment upload, saved replies and coordinator activity. T3 project and worker authorization remains separate.
- Used T3's supported 50-run history limit during coordinator handoff, retaining exact-run lookups and all source/worker quiescence guards.
- Retained terminal legacy assignments with terminal, unbound worker references as historical handoff records without inventing environments or routing them as live workers. Active or conflicting references still block cutover.
- Accepted T3's supported 12-character pairing codes for the separately authorized worker event connection.
- Matched T3's implicit-default Codex instance and existing mise launcher, pinning the already-installed Codex 0.163.0 without installing or updating a provider. Preserved exact model/options and exposed bounded worker-stream disconnect reasons during supported setup.
- Limited live worker subscriptions to unfinished accepted runs and completion wakes to changed run states on active work, preserving terminal/stopped history and pending records without waking historical backlog.
- Prepared the empty native coordinator session and recorded its actual model/policy acknowledgement before source-owner handoff, without sending a user turn or activating the new coordinator.
- Recovered an acknowledged but unpersisted empty provider thread only after its exact native “no rollout” rejection and proof that no input was dispatched. Retained the prior native identity, serialized setup, and preserved uncertain creation instead of retrying it.
- Matched T3 custom Codex model names, explicit and fallback capabilities, and Standard/default tier handling. Kept exact configured choices separate from native suggestions, authentication and actual provider acceptance; added public execution-settings comparison through the separate worker read connection.
- Redesigned the pre-connection welcome as a compact Tot Bot introduction: the companion sits beside its greeting, one Connect with T3 Code action leads, and the T3 server address stays secondary with a Change control. Other devices see a plain note when the address is loopback. The disabled composer, sidebar trigger, work-area button and integrations list are hidden until T3 connects; Settings stays available.
- Ordered sidebar projects and work-area project choices by the latest available T3 thread activity, keeping Workspace last and catalog order for ties or missing dates. Reused existing thread summaries without new history requests.
- Made Add > Changelog offer a project picker even with a current project. Different project/workspace changelogs retain distinct tabs; choosing the same project preserves its workspace and another project uses its checkout.

- Added the Tot-owned native provider-session path with bounded developer identity, genuine user inputs, scoped context/worker tools, sanitized direct event journaling/SSE, and explicit legacy/Tot-provider source namespaces. Exact profile/model readiness, separately paired worker streaming and acknowledged cutover remain required.
- Added the explicit Bot name control and validation, using the same persisted personal name in Tot Bot identity instructions and assistant-name surfaces without changing the Tot product brand or historical IDs. Saved names refresh at an idle turn boundary.
- Superseded ordinary-thread activation of the dedicated T3 foundation service. Preserve its data/process and normal T3 workers; final installation and actual Tot restart/relaunch wait for the combined development batch.

- Added a checksum-pinned Tot-managed headless T3 coordinator service, separate coordinator and normal-worker authorization/catalogs, environment-bound execution routing, and a durable acknowledged cutover/rollback flow. Linux installation provisions the dedicated loopback runtime while preserving normal T3, the conversation, profiles, and old work references. Managed authorization and migration completion remain explicit setup gates.

- Added private GitHub development branch snapshots and an exact-run Mac arm64 artifact installer. New builds retain the candidate version from `package.json`, carry the full source commit and workflow identity, and expire after 14 days. Existing 0.4.0 snapshots keep their original identities. Development pushes do not create tags or releases or mark this candidate shipped.

- Added Apple Silicon macOS arm64 client packaging, Finder connection settings for the existing private Linux HTTPS service, remote preview locality, and isolated platform artifacts with SHA-256 manifests. Prepared a platform-aware private GitHub or private HTTPS installer without publishing a release. Mac signing, launch, and Gatekeeper acceptance remain unverified.

- Browser opens in the selected project, verifies its running local HTTP pages, opens a clear match automatically and offers bounded choices when several match. Manual address input takes priority; desktop host identity prevents remote clients from opening the service host's loopback addresses as their own.

- Added client-bound, acknowledged Tot work-area navigation and local thread links, with safe public coordinator activity beside the ongoing conversation.
- Matched both floating chat-header controls to the compact work-area control sizing.
- Made verified-shipment settlement of eligible participating threads an explicit coordinator closeout duty, while preserving unfinished work and the persistent coordinator.
- Added compact inline durable project-goal cards with related correction provenance, accepted owners, evidence-backed progress, blockers and owned next actions.
- Added a narrowly validated current-source recovery route for dependency-unblocked original blocked assignments, preserving original ownership and acceptance receipts.
- Distinguished primary Files/Changes/Notes tabs from compact workspace and secondary change-scope controls, following the local T3 panel hierarchy.
- Added a rendered project Changelog work-area tab with bounded safe discovery and visible-file refresh.

- Enabled retained word wrap by default in Files and Changes, with accessible wrap/copy controls and Pierre measured, virtualized source/unified diff rendering.
- Replaced the native Workspace dropdown and custom work-area view/scope buttons with the installed shadcn Select and ToggleGroup compositions.

- Bounded conversation history, older-message paging, incremental state updates and streaming text patches.
- Smaller coordinator follow-ups, shared concurrent metadata reads and slower polling of historical questions.
- Explicit checkout/worker workspace selection, branch-range Changes, file revisions and local dev-server discovery.
- Desktop preview controls and request-linked project preview opening. Agent control of native preview content remains unavailable.
- Attachment-only requests retain the actual empty caption and original attachment content.
- Kept the agent bar closed by default and compacted pasted-text attachment chips.
- Added a unified work-area tab strip, add menu, pinned files, workspace/scope selectors, windowed source/diff viewing and worker highlighting.
- Removed the duplicate top-right Overview icon; the right-sidebar control opens the work area, with Overview still in navigation and the add menu.
- Subsequently removed Overview completely, including navigation, add choices, shortcuts, idle opening and its exclusive metadata endpoint. Saved Overview tabs are discarded while supported tabs and separate chat drafts/settings/work are retained.
- Kept mobile add choices in one viewport-bounded, searchable pane with Back navigation and wrapping labels; bounded surface scrolling and the safe-area composer dock, and prevented covered chat content from bleeding through.
- Normalized routing model selections before dispatch; retained proven-rejection retry receipts and bounded server-restart continuation evidence without weakening stop gates.
- Backfilled verified prior release entries.
- Documented branch-based development and changelog policy.

This candidate is not shipped. Local packaging, installation, user review and performance results are tracked separately.

Prior dates below use UTC. Release entries are backed by Tot release receipts and the corresponding Git package versions, except 0.2.0 as noted. Historical checks were not rerun for this backfill.

## 0.3.3 - 2026-10-18

Commit [671ef916](https://github.com/hapwi/tot/commit/671ef9164ad347a09e9be89bcfceadcde95ef4cf).

- Moved the working indicator into the final conversation row with a 10px gap after content and footer.
- Retained activity logic, shimmer, reduced-motion rules and existing scroll settings.

## 0.3.2 - 2026-10-18

Commit [896e16d5](https://github.com/hapwi/tot/commit/896e16d5fdc3f2fc4d23cdeb7cb3a12759f466f5).

- Redesigned verified release cards and added service version to the sidebar.
- Unified real-execution avatar activity and the Tot is working shimmer line.
- Improved chat images and bounded question cards with persistent answer actions.
- Added desktop service startup and durable per-user service provisioning.
- Improved active coordinator and unfinished assignment continuation routing.

## 0.3.1 - 2026-10-18

Commit [10215754](https://github.com/hapwi/tot/commit/10215754de3e4f6f821f38943cd0bc5dedd7ce54).

- Added validated project routing to preserve unfinished owners and reject settled-owner reuse for new work.
- Updated coordinator policy and architecture documentation.
- Installed Tot 0.3.1 and activated the local service and desktop app.

## 0.3.0 - 2026-10-18

Commit [876ff064](https://github.com/hapwi/tot/commit/876ff064cb3540615de8ab68364ffff867d421eb).

- Desktop workbench and manual embedded preview with honest web/mobile fallback.
- Durable persona and memory improvements.
- Attachment/paste and reply improvements.
- Claude UI polish with consistent slim scrollbars.
- Preserved private web/PWA support and disabled parked Vercel Git auto-deployment.

## 0.2.3 - 2026-10-18

Commit [268fe35a](https://github.com/hapwi/tot/commit/268fe35a7e9239a1670c3b2bc9d6806075a24a09).

- Shortened coordinator policy and removed conflicting thread/direct-edit permissions; exact named-provider routing remains within supported T3 authority.
- Derived continuation/lifecycle reminder from the same policy source; retain persistent custom instructions, pinned workflow, scoped memory and one lifecycle/release receipt schema.
- Expose loaded policy/reminder hashes for nonmutating runtime verification.
- Remove code-block edge masks and improve dark comment contrast while preserving light syntax colors, copy and horizontal scrolling.

## 0.2.2 - 2026-10-18

Commit [d30ff55a](https://github.com/hapwi/tot/commit/d30ff55ae7dd8fa5bea7353a8746f6321826479e).

- Track exact delegated child and verified automatic parent continuation through final integration.
- Persist and retry idempotent completion-report delivery without reopening archived conversations or mistaking reporting for running work.
- Remove misplaced local Machines controls and clarify the retained connection-file boundary.

## 0.2.1 - 2026-10-18

Commit [a9bd3885](https://github.com/hapwi/tot/commit/a9bd3885ae0624bb2d21b8bfb532d5a4fd95ed46).

- Align the following timeline before paint when the composer changes height.
- Keep paused reader anchors and existing composer expansion/collapse behavior.

## 0.2.0 - 2026-10-18

Commit [e394437f](https://github.com/hapwi/tot/commit/e394437f1352dbd1118364e386226af7e314e341).

- Added approved local machine pairing and private connection handling.
- Made routine send status quieter.

The date is the verified version commit date. No 0.2.0 release receipt was available.

## 0.1.1 - 2026-10-18

Commit [f9263bb4](https://github.com/hapwi/tot/commit/f9263bb49de89bd116cf1cbe68fc49bf05435acf).

- Recover interrupted completion reporting with truthful live execution state.
- Deliver followups through native steering or explicit safe queue without ordinary interrupts.
- Verified release cards, compact bubbles and corrected assignment-routing policy.
- Single-layout sidebar/composer transitions and bounded textarea auto-growth.

## 0.1.0 - 2026-10-18

Commit [6547d815](https://github.com/hapwi/tot/commit/6547d815e259955a99bafd6513ea35379c2b93dd).

- Smoother mobile chat, reliable pause controls and reader position.
- Inline questions and reply context, a floating header and new app icons.
