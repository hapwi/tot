# Tot-owned projects and execution

Tot owns new project work in its bundled Orchestrator V2 backend. Regular T3 Code remains a separate application. This changes the previous companion model; T3's open-source code remains the implementation reference and retains its attribution.

Repository folders stay outside Tot's private state. For example, `/home/hapwi/github/tot` remains the Tot code project, while the host stores conversation and execution records under its private `TOT_DATA_DIR` and uses `chat/workspace` there for internal coordination. A project worker's working directory is its registered repository or selected checkout, not the internal workspace. Working on Tot's own source follows the same boundary as any other project.

## Thread boundaries

Tot links a task's PR to its exact native worker when there is one verified owner. The native server then settles the idle worker when the PR merges, using the project's auto-settle preference. An open PR in the same stack, queued work, pending decisions or a pin can keep the worker open. The persistent Tot chat, project bots and personas stay available after a merge. Settlement preserves the thread and its history. Worktree cleanup has separate checks.

Related unfinished changes go back to the exact worker and checkout. A `/project` bot can handle a small fix itself when its checkout is free and repository rules allow it. A settled worker stays in history. New work gets a fresh thread, using earlier results or a verified base as context. Independent deliverables in the same project can run in separate worktrees from committed source even if they touch the same files. One integration owner resolves overlap and verifies the combined result. Work that depends on unpublished changes can stay with its owner or use a shared team workspace. Read-only work can share the checkout. A project bot settles a child after integrating its result, using the live thread state to protect pending work, decisions and pins. Worktree removal requires its own verified cleanup.

Reporting a result in chat does not settle its worker. A new project-bot request waits for a worker handoff turn to finish, then runs in the same bot thread with its own request scope. An accepted worker can still send a blocker or decision to the bot in a queued message bound to the original assignment.

Outside the shared team workflow, implementation workers default to checkpointing their own checked changes in a local commit on the assigned branch. The handoff names the checkout, branch, commit and any files left uncommitted. A user request for an uncommitted draft, a repository rule or an approval gate overrides this default. Local commits do not authorize remote delivery. Cleanup audits read each inspected linked checkout and compare the actual local default ref with remote HEAD separately from the branch open in the project folder. Dirty checkouts are not automatically active work.

Automatic closeout inventories Tot's recorded native worktree bindings, including read-only threads without their own PR card. It reads their exact checkout/default-branch tips and sends them to the native verifier. An idle worker can be eligible after a completed, failed, interrupted, cancelled or rolled-back turn; the last turn's label is not proof of whether the checkout was delivered. Stops, holds, pending work and file/delivery checks still apply. For intermediate commits in a squash-merged release, the provider must identify a merged PR whose source history contains the checkout and whose merge commit is included in the delivered main history; a similar file diff is insufficient.

Managed worktree closeout uses `tot_cleanup` with an exact target, or the recorded shipment closeout route. Tot's existing PR refresh automatically closes recorded project worktrees after a live-verified merge and completed owners, with persisted results and bounded retries. Routine closeout does not require the user to repeat approval wording in each follow-up. Every owner must belong to Tot's saved project execution; stops, holds and active work remain protected. The host advertises `totManagedWorktreeCleanup` only with its path-scoped native operation. It verifies delivery and files, releases eligible idle sessions and historical bindings, and removes the exact checkout and local branch while preserving thread history. Ordinary T3 storage sweeps retain their existing behavior; older or external backends are never sent a global sweep as a substitute. A failed or retained item remains explicit rather than being reported as removed.

- The main Tot conversation receives genuine user messages and reports results.
- Validated worker results and unfinished-request checks queue into the main conversation as notifications, after Tot's current reply. Each keeps its conversation epoch and exact task scope. They do not move user messages or canonical tasks, gain permissions, cancel work, or release holds. The worker's result card is posted first, and Tot answers in the conversation.
- Project implementation runs in ordinary Tot project threads bound to the registered repository and requested workspace. Native tools, provider selection and permissions belong to Tot's backend. These workers receive project-worker guidance and native credentials rather than the coordinator gateway and identity.
- Temporary research and browser children remain separate from project implementation.

Independent threads can run concurrently; sharing a provider can still mean sharing its capacity and rate limits. This change does not establish a measured live latency improvement or remove model reasoning time.

## Managed project workspaces

Ask the project bot to start a team, name its deliverable and tell it when to hold a handoff for review. The bot delegates an integration owner with `isolation: "managed"`. Codex and Claude Agent contributors can share the same workspace. An independent group can use another workspace under the same project request. Routine collaboration uses the host's SQLite database and requires no Git repository or GitHub connection.

The owner opens the workspace with selected source files or directories. The import reads current regular files, including uncommitted edits, and preserves the original folder. Select only the inputs the team should share. A directory import skips Git metadata and rejects symlinks and special files. An empty selection starts an empty workspace. A sibling snapshot can seed a workspace. To continue an earlier reviewed request, the same project bot can fork its workspace using the exact reviewed snapshot. The fork retains the original export baseline.

Give each assignment an ID, concise title, full brief and exact file paths. Tot delivers the brief in the contributor's first turn. `status`, `workspaces` and `read` expose the owners, progress and proposed versions. Project activity shows each open assignment and its review status. A contributor can inspect a peer's proposal, write to its own reserved paths and hand off with evidence. Concurrent claims on the same file or directory prefix are rejected. Each write needs the observed version. For large or binary files, use `chunk` with byte offsets and resume at the recorded upload size. Use `remove` for deletion.

The owner reviews a ready handoff and explicitly integrates the observed revision. Tot checks the bases and moves the workspace head to one new immutable snapshot in the same SQLite transaction as the assignment's new status. A sibling's `import-handoff` creates a pending proposal with its original authors and evidence. A changed base leaves both versions available for comparison. Withdraw the conflicting import or create a new destination assignment based on the observed files and reconcile them explicitly.

Use `tree` and `history` to inspect a snapshot and its provenance. To recover an earlier state, resolve outstanding assignments and use `restore` with the current revision, the selected snapshot and a reason. This appends to history. `materialize` makes a fresh working copy for the owner's combined checks. Edits to that copy cannot change the saved snapshot. Record the checks with `finish`. Lost dispatch acknowledgments retain ownership until reconciled against the native child roster.

When authorized to publish, `export` gives the owner a binary Git patch for the reviewed snapshot against its original import. Apply it in a prepared publication checkout, verify the target base with `git apply --check --index`, then use the project's ordinary commit and PR process. File modes in Git retain its usual executable-bit semantics. Tot stores file bytes and paths, excluding symlinks, empty directories, extended attributes and change-only renames as first-class objects. Snapshots and review copies currently require local storage. Large imports and exports can occupy the host while they run.

Teams already using linked Git checkouts retain their existing workflow and recoverable apply journal. This older mode supports regular UTF-8 files up to 256 KiB in existing directories. Changed HEAD, index or working files require reconciliation. A process writing outside Tot can race the last version check. External readers may see an intermediate multi-file filesystem result. The managed snapshot transaction covers the internal version history. Importing a changing external source tree or applying a patch to a live checkout has different consistency limits.

## Existing projects

When the capable backend activates, Tot saves the previous primary T3 connection, project catalog and worker-event grant as a disabled legacy environment. Existing task, worker, thread and run references retain their exact identities. They are not migrated, restarted or recreated.

The cached local project catalog supplies repository names, IDs and folder paths for import into Tot's own project registry. Import canonicalizes each folder, preserves repository files, skips duplicates and reports unavailable folders individually. It does not copy T3 provider settings, scripts, credentials or thread history. Remote paths are not assumed to exist on the Tot host.

Settings → Projects shows the import result and can retry it. If the previous T3 connection was remote, register the corresponding repository folders on the Tot host explicitly. A project with an accepted external worker still active cannot start a new Tot worker until its original owner finishes or is explicitly stopped.

## Adding a project

First-run onboarding also offers **Import from T3 Code**. Connect to the supported T3 endpoint on the Tot host and approve a separate `orchestration:read` grant. Tot reads its paginated public project list, validates local folders and registers them in its own backend. The grant is stored separately from execution connections; no private database, provider credentials or existing thread history is imported. Duplicate folders reuse their Tot registration, and unavailable folders appear individually. An expired source connection needs renewed approval.

The default local endpoint is `http://127.0.0.1:3773/mcp`; its approval page opens on that computer. From another device, use T3's configured private HTTPS endpoint instead. Tot verifies that a remote-address source identifies the local T3 instance before accepting its folder paths. Folders on another computer must be added explicitly on the Tot host.

Open Settings → Projects, select an existing repository folder and optionally name it. The desktop folder picker works only when that desktop runs on the selected Tot host. Other clients enter an absolute folder path on that host. Tot validates the folder and registers it through its own public project API. Code stays in the existing folder; Tot's private coordinator workspace cannot become a project.

Each Tot-owned project gets a project bot automatically. Choose it with `/` in the composer. Its persistent thread opens on the first message. Workers launched by the project bot and workers started by Tot use the same UI guidance and pinned Hapmode instructions when Hapstack is enabled.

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

### Reconcile checks and cleanup

Use `tot_reconcile_checks` with the accepted work, thread and run to read actual command IDs and exits. Worker activity intentionally omits command execution items. Missing IDs in worker tool outputs do not mean native evidence is absent. Supply `itemIds` in the original check order to correct a handoff that abbreviates commands. Tot reads the exact native input and exit, retains the original receipt, and independently verifies the replacement. All reported checks remain accounted for. A compound command proves only its own exit, not the exits of individual commands joined with semicolons. Unavailable evidence remains a blocker. Reconciliation does not complete work, grant approval or lift a stop.

Path-scoped native cleanup archives JSON handoffs under the backend state's `cleanup-handoffs` directory when `.tot` contains only bounded `handoffs/*.json` reports. Content hashes and a manifest preserve the exact bytes and original names outside the removed checkout. Unknown files, symlinks, invalid JSON and failed archive verification retain the checkout. Managed closeout follows the configured native cleanup rule: the default `uncommitted-changes` rule permits Git-ignored dependencies, build output and local environment files without another discard prompt. An explicit `any-local-files` rule still retains other ignored files. Managed closeout always retains tracked and untracked edits unless the user authorizes discard, even if the general storage policy permits deleting them. Unknown `.tot` contents remain protected under either rule. Ignored files in the preserved main checkout do not block its fast-forward; Git refuses to overwrite them, and tracked edits, untracked files and active sessions still prevent synchronization.

Automatic closeout removes the exact merged remote branch after native local cleanup, in every Tot-owned project including Tot itself. Successful local removal is persisted before remote deletion, so a failed remote operation retries without removing the checkout again. A separate user-directed `tot_cleanup` call can still set `cleanupRemoteBranch` on its exact target with explicit authorization. It verifies the GitHub origin, live default branch, exact merged same-repository PR, absence of open dependent PRs and local bindings, and unchanged remote head. The push uses an expected-head lease. A failed or changed precondition retains the remote ref. Stops and holds remain authoritative. Do not use lifecycle `close-out` for routine completion; that action deletes selected task history.


## Production deployment updates

For registered projects with a GitHub remote, the Tot host checks GitHub deployment history on startup, after reconnecting, and every five minutes. The first check establishes a quiet baseline. Subsequent checks use the saved position to recover production deployment outcomes recorded while the host was away. The host needs read access to the repository through its GitHub CLI account.

Successes appear in Tot chat. Failures include the commit and any failure detail or log link GitHub supplies. Tot excludes preview deployments. This uses the repository’s deployment records and works without a public webhook endpoint.
