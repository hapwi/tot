# Tot-owned projects and execution

Tot owns new project work in its bundled Orchestrator V2 backend. Regular T3 Code remains a separate application. This changes the previous companion model; T3's open-source code remains the implementation reference and retains its attribution.

Repository folders stay outside Tot's private state. For example, `/home/hapwi/github/tot` remains the Tot code project, while the host stores conversation and execution records under its private `TOT_DATA_DIR` and uses `chat/workspace` there for internal coordination. A project worker's working directory is its registered repository or selected checkout, not the internal workspace. Working on Tot's own source follows the same boundary as any other project.

## Thread boundaries

Main sends each project its own assignment. A direct message reaches the same persistent project bot without a round trip through Main. For one clearly named or selected project, Tot can carry the short, verified user message itself. A model-written brief cannot become approval. Split separate project requests and quote only each project's scope. An unfinished worker can own an open PR even after its most recent run completes.

Use `tot_project_board` with `action: "delivery"` and a project ID in Main, or in the bound project chat. This reads live and archived workers without sending a message. Filter by `requestId`, then use `nextOffset` for the next page. The worker's assignments describe accepted requests, including intervening runs. Each PR's own request IDs show recorded links. An empty list means the PR is known on the thread without a verified request match. The board shows recorded checks and review, not authority to merge.

Tot links a task's PR to its exact native worker when there is one verified owner, including an owned project-bot child. An interrupted link retries against the same environment, conversation and worker assignment on startup and during PR refresh. Ambiguous assignments stay linked only to the task. The native server then settles the idle worker when the PR merges, using the project's auto-settle preference. An open PR in the same stack, queued work, pending decisions or a pin can keep the worker open. The persistent Tot chat, project bots and personas stay available after a merge. Settlement preserves the thread and its history. Worktree cleanup has separate checks.

Related unfinished changes go back to the exact worker and checkout. New Git writers delegated by project bots default to separate worktrees. Independent writers refresh the advertised origin default and pin its commit without moving the registered checkout. Offline, Tot can use a cached origin default. Without origin, Tot prefers local main when present. A new direct request addressed to a settled, merged project worker starts a fresh assignment. Retrying the same request reuses the delegation key. An explicitly selected base, an assigned worktree or a verified predecessor commit keeps its exact source. An explicit origin branch requires a successful fetch. Refresh the default branch before integration and recheck the combined result. One integration owner resolves overlap and verifies the combined result. Read-only work can share the checkout. If the assignment needs uncommitted source or an explicitly shared checkout, keep it with that checkout. Worktrees isolate files and Git state, not devices or other shared resources.

For independent parts of one change, the project bot can send concurrent `delegate_task` calls with `forIntegration: true` and distinct `clientRequestId` values. Choose an enabled provider instance and model from `orchestrator_capabilities` when a specific harness is needed. Each writer checks and commits its part locally. Keep the same arguments and ID on retry. A different project gets its own assignment and delivery. An explicit worktree request fails if Git isolation is unavailable.

After reviewing the results, pass two to eight completed task IDs in `integrationTaskIds`. Tot verifies separate clean worktrees in this repository and records their heads and the base on a fresh integration thread. One worker merges those exact commits, resolves conflicts there, checks the combined result and owns the PR. A competing handoff identifies that owner. Send later fixes and base updates there. If intent is unclear, preserve the source branches and report the conflicting paths. The GitHub PR tool requires a clean, pushed integration head containing the base and every input. A merge still needs authorization. The lead can settle the source workers once their work is accounted for. Unverified or unique commits stay available for recovery.

Use the project worker inventory for status. If an unfinished worker yields for a shared checkout, the project bot can record the exact wait and the writer's handback with `tot_project_checkout`. Waiting workers appear under Snoozed. Tot starts one continuation on the same owner thread when that checkout is idle, without lifting a user's snooze, hold, stop or approval. A provider turn can finish before the assignment does. A project bot settles a child after integrating its result, and worktree removal requires its own verified cleanup.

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

The backend refreshes remote-tracking refs after merges and on its configured background schedule. The host checks those refs at startup and during the minute-by-minute PR refresh, including projects without Tot PRs. When a primary checkout is behind, Tot verifies the live remote default and matching upstream, checks for active owners and local edits, then fast-forwards in place. Keep the default branch checked out and tracking its same-named remote branch to participate. Local commits, pending Git operations, other branches and linked worktrees stay in place. Blocked updates retry on later passes.

Project status and dev-server command results include `defaultBranchSync` for tracked checkouts. A running managed preview is checked for reachability after sync. This does not prove that the app reloaded the new code. Tot does not restart it automatically.

### Reconcile checks and cleanup

Use `tot_reconcile_checks` with the accepted work, thread and run to read actual command IDs and exits. Worker activity intentionally omits command execution items. Missing IDs in worker tool outputs do not mean native evidence is absent. Supply `itemIds` in the original check order to correct a handoff that abbreviates commands. Tot reads the exact native input and exit, retains the original receipt, and independently verifies the replacement. All reported checks remain accounted for. A compound command proves only its own exit, not the exits of individual commands joined with semicolons. Unavailable evidence remains a blocker. Reconciliation does not complete work, grant approval or lift a stop.

Managed closeout retains local edits, untracked files, and ignored files, including local handoffs, unless the user explicitly authorizes discard for the exact checkout. General storage retention does not override that decision. Closeout leaves the registered checkout and its local default branch in place. Configured startup refresh, background refresh and merge notifications can update the matching remote-tracking ref without advancing the local branch.

Automatic closeout removes an owned remote branch only after native local cleanup and exact merge verification. Successful local removal is persisted before remote deletion, so a failed remote operation retries without removing the checkout again. A separate user-directed `tot_cleanup` call can still set `cleanupRemoteBranch` on its exact target with explicit authorization. It verifies the GitHub origin, live default branch, exact merged same-repository PR, absence of open dependent PRs and local bindings, and unchanged remote head. The push uses an expected-head lease. A failed or changed precondition retains the remote ref. Stops and holds remain authoritative. Do not use lifecycle `close-out` for routine completion because that action deletes selected task history.


## GitHub pull requests

Sign in with `gh auth login` on the computer running the Tot host. If `gh auth status` already shows an active account with access to the project, no additional sign-in is needed. Paired devices use the host's connection. No webhook, public endpoint or hosted relay is required.

The project PR window uses the host's GitHub CLI directly. Linked thread updates use the built-in GitHub provider, which defaults to that CLI login. A saved provider token, an environment token (`GH_TOKEN` or `GITHUB_TOKEN`), or an explicitly selected account can override the default. If views disagree about access, check which account the host uses.

When the account supports GitHub's event subscription preview, Tot connects directly to GitHub for up to five active linked PRs on github.com. For GitHub CLI logins, Tot uses `gh api` to manage the subscription and `gh event listen` to receive events. Watched PRs and pending CI take priority. Threads sharing a PR share one connection. Notifications about pushes, reviews, state changes, conflicts and completed check suites trigger a fresh read of the linked PR. Notifications cannot create, remove or reassign links.

Tot reads again on connection and checks connected links every five minutes to catch missed changes. Unsupported accounts, dropped connections and links outside the limit use polling automatically.

A visible PR window refreshes every 15 seconds until merge. Successful worker pushes, merges and closes trigger a refresh of that thread's open links. When polling, the host batches linked GitHub reads and aims to refresh pending CI and watched PRs every 15 seconds, other recent open links every minute, and quiet open links every five minutes after an hour of inactivity. Closed links are checked every 15 minutes for reopens. Merged links stop scheduled checks. Network delays and GitHub limits can extend those intervals.

## Production deployment updates

For registered projects with a GitHub remote, the Tot host checks GitHub deployment history on startup, after reconnecting, and every five minutes. The first check establishes a quiet baseline. Subsequent checks use the saved position to recover production deployment outcomes recorded while the host was away. The host needs read access to the repository through its GitHub CLI account.

Successes appear in Tot chat. Failures include the commit and any failure detail or log link GitHub supplies. Tot excludes preview deployments. This uses the repository’s deployment records and works without a public webhook endpoint.


## Worker checkout closeout

Tot records which project and thread created each dedicated Git worktree. Attaching an existing checkout does not transfer ownership. Tot checks recorded workers after completion and after the user deletes a worker. Stopping a run alone never clears its checkout. Generic storage retention and project previews do not authorize Git deletion.

The host retries when the owner finishes, a pin clears or the last open stack layer closes. A project bot can retry its own earlier settled assignment with the original receipt. A temporary automatic refusal reports `deferred` and no new decision card. Explicit Keep and pending decisions still apply. An approved list of clean, integrated targets is separate from destructive reset authority. Recheck the listed paths and heads. Leave changed targets alone.

A local branch belongs to its Git common directory. A remote branch belongs to the verified destination repository. A same-named branch elsewhere is independent only when those identities are verifiably distinct. Shared and unknown owners stay protected. A cleanup receipt records retention reasons, local removal and measured file bytes where available. Logical file sizes can differ from physical space reclaimed.

Closeout requires the verified commit to have reached the live default branch. Squash and rebase merges require a forge receipt whose merge result is still in that branch's history. Tot keeps shared checkouts, open PR heads and bases, protected branches, held or pinned work, and local changes, including ignored files outside the recognized build caches. Pending or unknown linked PR states and open stack layers defer automatic removal. The host checks for interrupted cleanup on startup and during PR refresh. It also keeps old branches and worktrees with no ownership receipt. Local closeout is journaled before deletion. On GitHub, Tot deletes a remote ref only when the creation receipt establishes that the ref did not already exist, the repository still matches, and the exact remote head passed the merge and protection checks. A failed check is recorded with its reason and retried independently of the worker's conversation.

If a dedicated worker switched branches in its checkout, Tot can remove the checkout once it verifies delivery of both the assigned branch and the checked-out tip. It keeps both branches because switching does not transfer branch ownership. After closeout the worker uses the registered project checkout again. Tot does not switch or advance the registered checkout during cleanup.
