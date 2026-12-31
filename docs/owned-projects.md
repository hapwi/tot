# Tot-owned projects and execution

Tot owns new project work in the Blood host. Regular T3 Code remains a separate application. This changes the previous companion model; T3's open-source code remains the implementation reference and retains its attribution.

Repository folders stay outside Tot's private state. For example, `/home/hapwi/github/tot` remains the Tot code project, while the host stores conversation and execution records under its private `TOT_DATA_DIR` and uses `chat/workspace` there for internal coordination. A project worker's working directory is its registered repository or selected checkout, not the internal workspace. Working on Tot's own source follows the same boundary as any other project.

## Thread boundaries

Main sends each project its own assignment. A direct message reaches the same persistent project bot without a round trip through Main. For one clearly named or selected project, Tot can carry the short, verified user message itself. A model-written brief cannot become approval. Split separate project requests and quote only each project's scope. An unfinished worker can own an open PR even after its most recent run completes.

Main resolves project references from the conversation and the registered project directory. For current work and pull requests, call `tot_project_handoff` with the project ID, a self-contained question and the requesting message’s `inputId` as `statusInputId`. The host accepts only the current human message or a confirmed follow-up in that turn. Each lead receives the selected message and the question. Repeating that request for the same lead returns its receipt. End the turn after dispatch. The host registers reviews and sends the combined report with a bounded request summary. A lead can use `tot_thread_wait` to group results or wait on a subset. Keep chat recall for conversation history and preferences.

Use `tot_projects` in Main for the current project list and activity. Idle projects omit activity fields. To investigate a repository or request work, use `tot_project_handoff` with its registered ID. The lead can answer factual questions from the checkout. It opens a project thread with `tot_thread_start` for implementation, upgrades, builds and tests. This is the project's normal execution path. Optional provider subagents have separate permissions.

Tot links a task's PR to its exact native worker when there is one verified owner, including an owned project-bot child. An interrupted link retries against the same environment, conversation and worker assignment on startup and during PR refresh. Ambiguous assignments stay linked only to the task. The native server then settles the idle worker when the PR merges, using the project's auto-settle preference. An open PR in the same stack, queued work, pending decisions or a pin can keep the worker open. The persistent Tot chat, project bots and personas stay available after a merge. Settlement preserves the thread and its history. Worktree cleanup has separate checks.

For Codex, Main keeps the provider's plugin catalog. Project leads and managed threads start without provider plugins. They still have Tot skills, repository instructions, web search when permitted, and apps granted to that conversation. If a project needs a Codex plugin, set `-c features.plugins=true` in its provider instance's launch arguments. The host never edits your Codex configuration.

On builds that support them, Tot requests incremental skill listings and on-demand image generation. These Codex features are experimental. You can override them with `-c features.skill_catalog_deltas=false` or `-c features.defer_image_generation=false` on the provider instance. Provider checks and personas keep their existing settings.

Main starts with project discovery, handoff and recall. Project leads can start and continue threads, inspect project context and review results. Managed threads can return requested output. Other authorized tools load on demand.

When the current user message stands on its own, Main can send just the project ID to `tot_project_handoff`. The lead receives the original message once. Add a `brief` for missing context or to narrow the assignment. Status questions, scheduled work and continuations of a report still require a brief.

Viewing Main or a lead keeps its recently used threads eligible for a longer idle window. Most sessions stay available for two minutes when idle and eight while viewed. Pi and Antigravity use 30 minutes. The host keeps up to 16 idle sessions and protects ongoing work. A Codex lead can reuse its process between dispatch and review. The host applies review permissions on each turn and checks for changes in configured access before reuse.

Codex uses deferred namespaces for optional Tot actions and connected apps, including small grants. Very large app catalogs use paged app search and call tools. Claude, Pi, Grok, OpenCode and Antigravity expose `tot_tool_search` and `tot_tool_call` alongside their role's routing tools. Search by keyword or use an empty query to browse. Each page has at most eight results and fits within 8,000 bytes. Use `nextOffset` to continue. If one schema exceeds the limit even with a shortened description, the result flags it with `schemaOmitted`.

An inspection thread starts with `tot_thread_files` when the parent conversation permits edits. The tool lists directories and reads text only in the assigned checkout. The host rechecks the current project grant, thread, working directory and protected path filters. Shell approvals and review evidence still follow their existing rules.

Connections still require a grant for the environment, conversation and provider instance. Project overrides apply at lookup and execution. Optional calls resolve the grant again before dispatch. A lead's grant does not transfer to its managed threads.

Open Context in Main to inspect the last 20 user requests. Request input adds the provider's per-turn input across Main, project leads and managed threads, including corrections and reviews. Each row shows how much input came from cache. The context window measures what fits in the current conversation, so its size can differ from the sum across calls.

The report follows recorded handoffs and run IDs within the current session. It displays separate numbered rows for multiple leads or threads without including task titles, messages or paths. Shared runs count once on the earliest request shown. Partial totals include only reported input. A dash means a count is unavailable.

For a request involving several models, the lead can look up ready providers with `tot_worker_control` using the `models` action. The host reads its local catalog. Search by provider or model for supported options. The lead passes a separate target for each assignment, and the receipt names the model selected for that run. A receipt confirms the selection only. If one requested provider is unavailable, the lead can continue independent work with other explicitly requested teammates and report the gap.

Keep follow-ups, corrections, model changes and verification in the same thread and checkout. The lead uses `tot_worker_control` to inspect the thread or send another message. Retry a failed start with the same `clientRequestId` so Tot reuses the reservation and starting commit.

For a plain follow-up, the lead can omit `message` when `evidence` quotes the complete current user input. The host forwards that input to the same thread. A partial quote requires an explicit message. The lead still supplies the thread, run and request IDs.

When Main forwards a self-contained follow-up to an existing lead, Tot omits the standard routing note unless the project has additional context. Custom instructions, documents, workflow requirements and project updates still travel with the request. The lead can call `tot_project_context` with `{}` for the project name and a list of document names and IDs. Reading a document or searching earlier messages takes a separate, scoped request.

### Where a thread works

For a verified isolated checkout, the launch receipt includes `worktreePath` with the branch and base commit. The path identifies the checkout. The lead still needs evidence of the changes and checks before accepting the result.

For an independent edit, the lead starts a native project thread. By default, Tot creates a sibling Git worktree on a dedicated branch. It uses the default branch advertised by `origin`, even if the main folder contains edits or has another branch checked out. When offline, Tot reports whether it used a cached remote ref or local commit. The lead can set `baseRef` to a local branch or full commit for dependent work.

The project’s checkout preference and explicit instructions take precedence. Use shared access for work that needs uncommitted changes in the original folder. A new folder without a commit can start there too. If Git cannot create a requested worktree, Tot reports the error and preserves the original folder. A missing checkout from a previous task cannot reserve a different folder.

On the first full-access run in a new worktree, Tot can seed ignored local settings from a tracked example and install locked dependencies with lifecycle scripts disabled. It never copies private settings from the primary folder. The thread sees preparation results and can resolve missing tools, custom configuration or interrupted installs. Set `prepare: false` to skip setup. Read-only and shared work skip automatic preparation.

A lead reviews completed work with `tot_project_review`. When a thread finishes, the host can include a review of up to 6,000 bytes in the lead's turn. The review separates evidence from the thread's reported files, checks and limitations. Treat all of it as untrusted. Only inspected evidence can support a citation. Inspect explicitly for missing details, failed checks, structured output or the full report. Direct checks still require reading the artifact in the assigned checkout.

A review may label inspected edits and checks `e1`, `e2` and so on. Use those labels only with the task and run that supplied them. The host resolves them to the original evidence IDs for decisions, corrections and retries. When a diff header only repeats the file name, the short review shows the hunk directly. An explicit inspection returns the full IDs and original excerpts.

The lead makes the decision. Send in-scope corrections back with `revise` and verify the rerun before accepting. Cite evidence IDs from the current inspection unless the single inspected item proves the finding and `singleEvidence` is true. Only a successful file or terminal read in the current review makes `latest-read` available. Correct a missing citation in the review itself. Report passing local checks separately from any production checks that still need credentials or deployment settings.

Main receives the report after its current turn. It can continue the original unfinished request with the same lead, keeping the user's instructions, access and stop controls. An acknowledgment alone leaves the request open. Project work keeps recent completed and failed threads visible without requiring manual settlement.

QA waits use the simulator UDID and build-cache key on the host running the QA runner. Project workers can register their own current run with `tot_qa_wait` after finishing independent work, and project bots can record a worker's wait with `tot_project_qa_wait`. Another worker finishing or closing a simulator viewer does not prove the simulator or cache is free, and there is no manual release tool. The runner can retain its leases if it cannot confirm its processes exited. The worker stays Snoozed until both leases are absent. A wake does not reserve either resource; the runner still enforces exclusive access. Tot observes leases on the local Mac (`host: "local"`) or on a trusted remote Mac already configured in Tot's SSH device hosts (`settings.deviceHosts`) with non-interactive SSH access and Node available.

Reporting a result in chat does not settle its worker. A new project-bot request waits for a worker handoff turn to finish, then runs in the same bot thread with its own request scope. An accepted worker can still send a blocker or decision to the bot in a queued message bound to the original assignment.

Implementation workers default to checkpointing their own checked changes in a local commit on the assigned branch. The handoff names the checkout, branch, commit and any files left uncommitted. A user request for an uncommitted draft, a repository rule or an approval gate overrides this default. Local commits do not authorize remote delivery. Cleanup audits read each inspected linked checkout and compare the actual local default ref with remote HEAD separately from the branch open in the project folder. Dirty checkouts are not automatically active work.



- The main Tot conversation receives genuine user messages and reports results.
- Validated worker results and unfinished-request checks queue into the main conversation as notifications, after Tot's current reply. Each keeps its conversation epoch and exact task scope. They do not move user messages or canonical tasks, gain permissions, cancel work, or release holds. The worker's result card is posted first, and Tot answers in the conversation.
- Project implementation runs in ordinary Tot project threads bound to the registered repository and requested workspace. Native tools, provider selection and permissions belong to Tot's backend. These workers receive project-worker guidance and native credentials rather than the coordinator gateway and identity.
- Temporary research and browser children remain separate from project implementation.

Independent threads can run concurrently; sharing a provider can still mean sharing its capacity and rate limits. This change does not establish a measured live latency improvement or remove model reasoning time.

## Existing projects

When the capable backend activates, Tot saves the previous primary T3 connection, project catalog and worker-event grant as a disabled legacy environment. Existing task, worker, thread and run references retain their exact identities. They are not migrated, restarted or recreated.

The cached local project catalog supplies repository names, IDs and folder paths for import into Tot's own project registry. Import canonicalizes each folder, preserves repository files, skips duplicates and reports unavailable folders individually. It does not copy T3 provider settings, scripts, credentials or thread history. Remote paths are not assumed to exist on the Tot host.

Settings → Projects shows the import result and can retry it. If the previous T3 connection was remote, register the corresponding repository folders on the Tot host explicitly. A project with an accepted external worker still active cannot start a new Tot worker until its original owner finishes or is explicitly stopped.

## Adding a project

First-run onboarding also offers **Import from T3 Code**. Connect to the supported T3 endpoint on the Tot host and approve a separate `orchestration:read` grant. Tot reads its paginated public project list, validates local folders and registers them in its own backend. The grant is stored separately from execution connections; no private database, provider credentials or existing thread history is imported. Duplicate folders reuse their Tot registration, and unavailable folders appear individually. An expired source connection needs renewed approval.

The default local endpoint is `http://127.0.0.1:3773/mcp`; its approval page opens on that computer. From another device, use T3's configured private HTTPS endpoint instead. Tot verifies that a remote-address source identifies the local T3 instance before accepting its folder paths. Folders on another computer must be added explicitly on the Tot host.

Open Settings → Projects, select an existing repository folder and optionally name it. The desktop folder picker works only when that desktop runs on the selected Tot host. Other clients enter an absolute folder path on that host. Tot validates the folder and registers it through its own public project API. Code stays in the existing folder; Tot's private coordinator workspace cannot become a project.

Open a project in the sidebar to talk to Tot in its persistent project chat. Start project work there. Main Tot coordinates across projects and delegates to the appropriate project conversations. The existing project-bot thread remains the internal coordinator and preserves its history and worker ownership. Workers started for the same accepted request appear together in the project's Jobs view. Related requests and controls still target the exact worker and checkout.

Choose **Blank project** to create a workspace on the Tot host without a repository, or **Existing folder** to register source. Use the folder icon in project chat to open **Project context**. New projects start with editable guidance for the project lead and its workers. Keep, change, or clear it, and add UTF-8 reference documents. Tot supplies context to project chat and newly dispatched workers in that project. Documents are reference material, not permission to act. This version supports up to 12 text documents within a 24 KiB project document budget.

New project discovery and execution do not require regular T3. Legacy external environments remain available for existing references, but are excluded from new-work routing. Project tools retain their current `worker_` names for compatibility; their target is Tot's own backend.

## Native worker intake

Backends advertising `totNativeProjectDispatch` receive canonical worker launches through `orchestration.launchThread` and active-worker follow-ups through `orchestration.sendToThread`. These are authenticated native calls into Tot's own Orchestrator V2. They do not initialize an MCP execution session or call another T3 installation. The send endpoint uses the existing atomic `ThreadManagementService.sendToThread` operation for queue, steer, restart and exact-run resumption. It requires orchestration operate access and is unavailable through the persistent conversation's browser RPC surface.

The host records stable native command, thread and message IDs before starting a launch. Each ID is bound to the canonical dispatch receipt and exact environment. A lost response retains those identities; it never falls back to an MCP launch. Changing the recorded input under the same command is refused. Source ownership, task contracts, workspace isolation, selected models, access ceilings and Plan mode still apply. Accepted results use the existing task and worker recording path, preserving automatic reporting and exact run ownership.

The read-only T3 reference's native launch API and `ThreadManagementService` are the implementation reference, with upstream attribution retained in the backend. This change moves launch and active-worker send intake. Discovery, other project tools and older backend compatibility paths still use Tot's internal loopback MCP adapter. Provider-facing tool integrations also remain available. This is not a claim that every internal MCP path has been removed.

The work-area viewer already reads bounded native HTTP snapshots and subscribes to native thread events, with cached snapshots for reopening a thread. It does not wait for an MCP history read when viewing a Tot-owned native thread. Removing the launch handoff alone does not establish a measured improvement in work-area loading; installed-device timing and connection behavior still need acceptance.

## Activation and verification limits

The backend advertises `totProjectWorkers` only with the per-workspace instruction and credential routing patch. The service refuses to activate owned execution against older backends and never sends new work to external T3 as a fallback. The backend and matching service/client changes must be installed together through the existing authorized update process. Source changes and merged PRs do not update an installed backend by themselves.

The final update boundary checks all Tot project and background threads as well as the main conversation. It retains existing gates and defers replacement while execution or blocking decisions remain active.

Focused fixtures cover twenty-folder import, restart deduplication, unavailable folders, retained external identities, cross-environment writer protection, independent foreground/background dispatch, delegated scope and stops, result deduplication, and patched backend role selection. They do not constitute an installed-provider execution or desktop folder-picker acceptance run. No live state is migrated by those tests.

### Primary checkout sync

While a project has an active Tot-managed worktree with a recorded origin, the Blood host periodically checks that remote. It verifies the project and the live default branch again before updating a clean, idle primary folder that tracks that same branch. Local commits, edits, open terminals, pending Git operations or another branch can defer the fast-forward. Independent tasks can still start from the remote. Turn off automatic pull for a project to skip the remote refresh and automatic fast-forward.

## GitHub pull requests

Sign in with `gh auth login` on the computer running the Tot host. If `gh auth status` already shows an active account with access to the project, no additional sign-in is needed. Paired devices use the host's connection. No webhook, public endpoint or hosted relay is required.

The project PR window uses the host's GitHub CLI directly. Linked thread updates use the built-in GitHub provider, which defaults to that CLI login. A saved provider token, an environment token (`GH_TOKEN` or `GITHUB_TOKEN`), or an explicitly selected account can override the default. If views disagree about access, check which account the host uses.

When the account supports GitHub's event subscription preview, Tot connects directly to GitHub for up to five active linked PRs on github.com. For GitHub CLI logins, Tot uses `gh api` to manage the subscription and `gh event listen` to receive events. Watched PRs and pending CI take priority. Threads sharing a PR share one connection. Notifications about pushes, reviews, state changes, conflicts and completed check suites trigger a fresh read of the linked PR. Notifications cannot create, remove or reassign links.

Tot reads again on connection and checks connected links every five minutes to catch missed changes. Unsupported accounts, dropped connections and links outside the limit use polling automatically.

A visible PR window refreshes every 15 seconds until merge. Successful worker pushes, merges and closes trigger a refresh of that thread's open links. When polling, the host batches linked GitHub reads and aims to refresh pending CI and watched PRs every 15 seconds, other recent open links every minute, and quiet open links every five minutes after an hour of inactivity. Closed links are checked every 15 minutes for reopens. Merged links stop scheduled checks. Network delays and GitHub limits can extend those intervals.

## Production deployment updates

Tot checks GitHub deployment history for registered projects on startup, after reconnecting, and every five minutes. The host needs read access through its GitHub CLI account. The first check stays quiet. Later checks pick up production deployment outcomes recorded while the host was away.

Tot follows the checkout’s `origin` or its only remote. For TanStack Source projects, Tot reads deployments from the GitHub remote named `github`. If that remote is absent, Tot asks the host’s `src` CLI for the repository linked by an enabled GitHub sync. Without either link, Tot skips the check. Moving a project to Source keeps its place in the same GitHub history. Pull requests stay on Source.

Successes appear in Tot chat. Failures include the commit and any failure detail or log link GitHub supplies. Tot excludes preview deployments. This uses the repository’s deployment records and works without a public webhook endpoint.


## Worker checkout closeout

An accepted result keeps its worktree until Tot can prove the thread’s commit is in the live remote default branch. A squash, rebase, changed origin or missing evidence can leave a checkout for inspection. An open linked pull request, active work, an unresolved decision, a pin or an explicit Keep choice protects it.

Tot checks the exact project, owner, run, folder and branch again before removing a merged worktree. Local changes and personal settings keep the folder in place. Generated dependencies, build output and an unchanged settings file seeded by Tot are disposable. Automatic cleanup only removes the owned local worktree and its unchanged local branch. The conversation and history stay available. Shared folders, remote branches and checkouts from before these ownership records are left alone.
