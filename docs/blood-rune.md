# Blood backend for the Rune desktop

The target is a complete Blood replacement for both the Tot host and its bundled project execution server. The existing Rust Rune desktop can stay on the HTTP interface. The installed app still uses Node. The Blood executable runs separately and never proxies missing routes to the installed host.

## Rune and Blood UI

[Dax confirmed a Rune port](https://teapaw.org/thdxr/status/2131594544512934059). The [first public Blood UI source](https://github.com/anomalyco/blood/tree/2d107f137191b2c89b36998034017627a48fbf34/pkg/ui) arrived in a release snapshot without a public history tying it to a particular Rust Rune revision. Both support native GPU rendering, layout, animation and virtual lists. There is no demonstrated source compatibility.

Tot's [workspace view](../apps/rune/src/workspace_view.rs) returns a Rune `El` from Rust. Blood UI builds a `ui.View<Msg>` with `draw` and handles messages with `on`. Using Blood UI would require a separate UI port. The [Rune saved-prompt client](../apps/rune/src/host/stash.rs) already exchanges HTTP and JSON, so the server can change languages independently.

## Before and after

| Behavior | Existing host | Blood development host |
| --- | --- | --- |
| HTTP | Node in src/server.ts | Blood http.App on an ephemeral loopback port |
| Stored settings | Node SQLite, settings(key, value) | System SQLite through a small C binding, with host tables, FTS5 search, triggers and indexes |
| GET and POST /api/prompt-stash | PromptStash | Transactional merge, revision reads, 20 entries and 400 remembered deletions |
| GET /api/instruction-history | Stored instruction history | Same empty and populated responses |
| GET /api/host-update-boundary | hostUpdateBoundaryView | Same session projection, excluding message content |
| Identity and local pairing | Pairing, browser and device approvals | Host identity, local access, one-use invitations, bearer permissions and revocation |
| Profile and memory settings | Owner name, facts, review, history, export | Name, corrections, suggestions, scoped lists, paging, forget operations and text export |
| GET /api/memory | Conversation and personal memory search | FTS5 results, project filters, chronological pagination, and profile budget |
| Project settings | Inventory and pins | Stored inventory, import summary, pins, open acknowledgements and public runtime migration fields |
| Project limit recovery | Signed gateway callback | Loopback callback with exact owner, project, stop and hold checks |
| Execution storage | Orchestrator V2 application log | Event and receipt storage connected to project registration |
| Project commands | ProjectService and ProjectStore | Create, edit and soft delete in SQLite. Five accepted events reproduced two rows with one active workspace after replay. |
| Thread records | Orchestrator V2 thread and provider tables | Internal creation, native binding, visits and interaction mode. Seven events across a project and two threads survived replay and a duplicate create. |
| Host worker | EffectWorker and provider process | A dedicated Blood task owns a separate SQLite connection. One start failed before delivery. The offline transport fixture exercised five delivered turns, including two live interruptions. HTTP stayed available during a held turn. |
| Checkpoint capture | CheckpointCaptureService and GitVcsDriver | Blood settles a waiting turn after recording its checkpoint. Four completed turns and a cancelled queue entry in a temporary Git repo produced six ready checkpoint rows after replay, including the initial baseline and a baseline for the skipped ordinal. A non-Git directory produced two missing rows. |
| Stop during startup | OrchestratorRunControl and provider start effects | The previous Blood path required a native turn ID. Two stops before delivery now produce zero prompts. Two stop requests during one delayed acknowledgement produce one interrupt after the ID arrives. |
| Active worker Stop | Rune posts to `/api/agent/stop` | Blood sends a scoped Codex interrupt and checks the run for up to one second. Two identical POSTs produced one provider interrupt. GET observed pending and confirmed states. |
| Worker controls | Rune posts to `/api/agent/native-control` | Blood supports `read`, `cancel-queued`, `pause`, `resume` and retirement of an exact pause via `stop` for locally owned workers. Cancelling one of three queued messages left two to run in order. |
| Resume | Tot worker control and Orchestrator V2 manual continuation | Previously, two queued messages blocked resume. The offline HTTP fixture now starts one continuation and then delivers both messages in order. Three resume requests delivered one continuation. |
| Worker transcript | Rune requests message windows from the TypeScript host | Blood serves local worker text from V2 projections at `/api/agent?view=messages`. The compiled test read both messages after restart, one per directional page, and a partial reply from an interrupted run. Foreign environments and private chat roots returned 403. |
| Codex stdio | CodexAdapterV2 | Internal text turns over a child process. New and resumed threads each replayed a corrected final answer. A third scenario refused a mismatched native thread. |
| First turn | OrchestratorMessageDispatch and EffectOutbox | Seven events and one pending provider start. A failed outbox insert left zero command events. A retry after reopening created no duplicate start. |
| Queued follow-up | OrchestratorMessageDispatch and indexed projections | The compiled worker delivered two queued messages in order after an immediate follow-up. A sixth message stayed held. The previous Blood worker only executed the first turn. |
| Workspace registration | Project add and create-workspace | Canonical paths, private directories, deterministic IDs and context seeds. Two registrations produced two events after alias and restart retries. |
| POST /api/projects/context | Project instructions and documents | Control-only reads and revision-checked edits, including document validation and restart persistence |
| Remaining routes and execution | Existing host and bundled server | Unimplemented |

### Reproduce the comparison

Use [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19) and the repository's Node version. The build requires SQLite development headers and a library with FTS5 and JSON support. The bundled Blood SQLite implementation could not open the full host fixture, so the host links system SQLite. From the repository root run

```sh
cd backend/blood
blood build --release -o ./tot
node compare.mjs ./tot
blood test --release -k "event store"
blood test --release -k "project dispatch"
blood test --release -k "thread dispatch"
blood test --release -k "first turn"
blood test --release -k "Codex transport"
blood test --release -k "compiled worker"
```

The comparison starts the Blood process in a temporary directory and uses the original TypeScript store as the reference. It checks response data, opens a full database backup from a fresh TypeScript store, restarts the process, and compares the final stored JSON including deletion history. It also checks local pairing, revocation, memory views, redaction, profile corrections and export. It exercises recovery with synthetic keys, checks pins against SQLite and compares project-scoped conversation searches with the original host. It does not launch the desktop or measure performance.

The native event test uses an in-memory database. The project test reopens a temporary database, retries accepted and rejected commands, forces a projection failure and verifies rollback, then rebuilds the projection. The host dispatches creation. Editing and deletion still need service integration, including child-thread deletion. Blood 0.0.19's default test link failed on a thread-local arena symbol on Linux. Release mode passed. On Linux x86-64 the same issue affected the upstream hello example. Both test and run passed with BLOOD_QUERY_V2_COLD=1. The development host uses tot-dev.execution.sqlite and tot-dev.execution for project state. A new host initializes a local environment. Registration refuses mismatched restored environments. Repository enrichment, discovery notifications and client-driven thread launch remain outstanding.

For manual development, run the binary from a disposable directory. It prints the local origin (set TOT_BLOOD_PORT for a stable loopback port), creates tot-dev.sqlite in its working directory and accepts writes with a matching Origin and X-Tot-Request set to 1. Use synthetic data only. Local processes are trusted. Bearer grants are scoped to the exact loopback endpoint and instance. Invitations expire after five minutes or at shutdown. Remote origins and forwarding headers are refused. Do not expose it remotely or use a live database. Recovery is disabled without a development-only tot-dev.gateway.key in the working directory. The harness creates that file in its temporary directory. Recovery currently requires an exact stored binding, refuses legacy unbound owners and keeps manual holds in force even for bounded changes.

The thread check uses synthetic native IDs and no provider connection. It exercises atomic rollback when the same provider thread is claimed twice, timestamp ordering and a per-thread replay. The dispatcher is internal. It still needs the chat launch path, rejected-command receipts, queue policy, other providers and broader replay support. The queue check uses a synthetic running turn with an existing provider thread. The persistence step expects a selected provider and handles the case without a checkpoint scope or steering. Unsupported event types abort the replay transaction.

The first-turn check selects an adapter explicitly and uses a new thread. The internal transaction handles a direct start with an unchanged model. It records a checkpoint scope. The worker captures the Git baseline before starting the provider. The test claims the start locally, simulates loss of the owning process and explicitly invokes recovery. The unfinished start and interrupt were cancelled. A checkpoint claim was requeued. Host startup takes an exclusive file lock and reconciles locally registered Codex starts. Other effect types still need startup integration. No live model requests were made.

The Codex test requires Python 3 for an offline child process fixture. Blood owns the pipe, framing, request IDs, dispatch, state transitions and streaming. The test splits a UTF-8 sequence across writes, interleaves a server request and notifications, and checks the final text, provider references and checkpoint request after replay. No Codex account or live turn was used. The host worker supports one Codex turn at a time. Interruption of nested work, resuming before a native provider binding exists and resuming with queued messages still need integration. Approval requests currently get a method error. Rich items, attachments, gateway-authorized threads, model options and rollback need further work.

The compiled worker tests need Python 3, curl and /usr/bin/git. The transport fixture starts the compiled host with TOT_BLOOD_CODEX set to the absolute path of the offline fixture and submits commands through the Blood execution store. The default host leaves provider execution disabled. The test verifies lock contention, HTTP access during a held turn, failure before initialization, transport loss, recovery after abrupt host exit and replay of partial messages. The HTTP checks cover transcript reads only. Private conversations, attachments, live subscriptions, context reports and chat submission still need their own paths. The worker currently starts a fresh process per turn and stops on unrecoverable storage errors.

The startup Stop check exercises a pending start and a worker blocked in thread creation. Both replay as interrupted with cancelled start effects and no prompt delivery. The transaction that records a running attempt immediately before the pipe write is the delivery boundary. After that commit, Stop records intent and waits for the native turn ID. The test verifies one interrupt after a delayed acknowledgement. When the isolated host exits before receiving a different acknowledgement, recovery records failure and never resends the prompt or guesses the provider turn. The external provider outcome in that case remains unknown.

The active Stop check uses a running local Codex turn with a known provider turn ID. The fixture blocks partway through a UTF-8 character until it receives the exact native thread and turn IDs. The worker preserves the partial response across read timeouts, holds queued work and records an interrupt request. A provider acknowledgement alone leaves the HTTP result pending. A terminal notification confirms the stop. The test also verifies a quick confirmation in one POST, rejection of unrelated targets, replay and preservation of a saved worker with the same thread and run IDs in another environment. The host and execution databases commit separately. The development host can spend up to one second waiting for a stop before the caller needs to check again.

The same offline Git fixture submits a second text command on the idle thread. A mismatched native thread ID prevented dispatch and left no receipt. After replay the worker resumed the exact original thread. Three queued messages arrived while the second turn was running. Rune’s HTTP cancellation request removed the first from delivery. The next local start was published with each checkpoint, preserving the queued run and message IDs. Retried commands produced one delivery each. Four provider turns survived replay, the cancelled run kept its original ID and the sixth message stayed queued. This path requires an unchanged model, workspace and provider binding. It covers successful Codex turns submitted through the internal dispatcher. Steering, release of independent holds, recovery after failed turns, provider handoff and client submission still need integration.

The compiled control test seeds a current chat session and worker ownership in the temporary host store. It uses HTTP to check the queue and cancel an unstarted local message. A read-only credential received 403, an operator received the exact cancellation receipt, and revocation caused 401. A foreign environment, missing ownership, direct follow-up and stale cancellation were rejected. A forced node write failure rolled back cancellation. Replay restored the cancelled run, attempt and node with one command receipt. Client submission through Main Tot or the project bot, additional active-run controls, worktree recovery and send-now remain open.

The manual resume check uses the same host control route as Rune. The initial command still comes from the internal dispatcher. An ordered-work hold and a foreign environment prevented resumption. A second worker in the same checkout produced `waiting-for-checkout` without a start. Retiring that worker’s pause blocked resumption. A forced execution write failure rolled back the new run. A successful request updated the exact work and queue records, retained the old run and preserved the other environment’s worker. A retry with the host receipt removed recovered the accepted result from execution storage. The host and execution transactions are separate. This path needs a checkpointed local Codex turn with an unchanged binding, model and checkout. Any queued entries must be locally tracked and held.

Pause records which queued runs it put on hold. Resume releases just those runs in the same execution transaction as the continuation. The offline check covered an empty queue, two eligible messages and a separate hold. With two eligible messages the provider saw the interrupted request, the continuation and both messages exactly once each. Transcript and checkpoint replay preserved submission ordinals 1, 4, 2, 3 in that execution order. The checkpoint scope uses the transcript position for snapshot numbering and retains the original run ordinal in `appRunOrdinal`. With one independent hold, both queued messages stayed queued. The queued resume case used a non-Git checkout.

The Git fixture uses a fresh repository with no commits. The staged version stayed intact while the baseline recorded the working copy and the final snapshot recorded one added line and one new file alongside fixture output. The test read both refs using the existing scope hash format, verified the branch list stayed empty and replayed the checkpoint and file records. The transport check reclaims a lost capture lease and rejects its stale owner. Only locally marked captures are eligible. Sparse checkouts, Git import filtering, rollback and full Git driver parity remain open. A repository containing the host state directory is excluded from capture.

Blood 0.0.19 lint currently reports unwired dispatch and recovery functions, catch-all error handling and a redundant clone. The release build and focused tests can pass while these warnings remain.

## Remaining migration

1. Complete remote device pairing, browser cookies, private networking and authenticated transports before connecting clients. [Blood's maintainers](https://github.com/anomalyco/blood#readme) warn against production use of its pre-alpha TLS and cryptography.
2. Port the remaining database schema and migrations, event streams, history, attachments and recovery. Exercise upgrades and rollback on disposable copies. Test non-ASCII tie ordering because Blood compares bytes where TypeScript uses localeCompare. The revision query currently expects canonical decimal text.
3. Port chat, providers, project execution, Orchestrator V2, worktrees, terminals, background jobs and host integrations. Preserve exact external environment, thread and run references. Verify cancellation and recovery across a host restart.
4. Compare the complete API with the Rune and mobile clients, including Host mode after window close. Measure startup, resident memory and latency under identical workloads before changing packaging or removing Node.
