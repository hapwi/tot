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
| POST /api/prompt-stash/file | Rune saves and restores draft files through this route. | Previously absent. An 8 KiB binary survived discard of the original upload and a host restart. Two restores returned distinct upload IDs. The remaining copy matched all bytes after the first was discarded. |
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
| Worker approvals | Blood refused all worker approval callbacks. | The offline worker received one command cancellation and one file approval. A separate symlink swap cancelled the file approval before delivery. |
| Optional questions | Blood rejected nonblocking prompts and Rune counted every live worker question as urgent. | Two optional prompts stayed open while text streamed. One was withdrawn and one was answered. The next message ran once after the active turn. |
| Live decisions | Blood returned method-not-found for Codex questions and approvals. | One offline turn received four acknowledged answers. A fifth request expired at turn completion. Interruption and restart each retired another pending question without redelivery. |
| Project worker results | The Blood worker stopped at its own thread. | Three completed workers queued one background notification. Rune showed two user turns with replies and one combined update. |
| Main chat project work | Main chat could launch zero project threads in Blood. | Each offline scenario produced one project worker, one matching retry and one report after the main reply. Shared and isolated read-only runs rejected nine tool calls each. The isolated edit run rejected eight. |
| Project worker dispatch | Blood rejected all inbound Codex tool requests. | One offline project turn used the delegate_task tool to create three native V2 worker threads. Nine calls produced three child deliveries, one matching retry, four rejections and one forced storage failure. |
| Host worker | EffectWorker and provider process | A dedicated Blood task owns a separate SQLite connection. One start failed before delivery. The offline transport fixture exercised five delivered turns, including two live interruptions. HTTP stayed available during a held turn. |
| Checkpoint capture | CheckpointCaptureService and GitVcsDriver | Blood settles a waiting turn after recording its checkpoint. Four completed turns and a cancelled queue entry in a temporary Git repo produced six ready checkpoint rows after replay, including the initial baseline and a baseline for the skipped ordinal. A non-Git directory produced two missing rows. |
| Stop during startup | OrchestratorRunControl and provider start effects | The previous Blood path required a native turn ID. Two stops before delivery now produce zero prompts. Two stop requests during one delayed acknowledgement produce one interrupt after the ID arrives. |
| Provider restart recovery | `recover_local_starts` cancelled every entry in `tot_codex_starts`, including durably accepted starts that had never been claimed. | Provably never-claimed local starts (`pending`, `attempt_count = 0`, accepted receipt, intact native scope and no interrupts) now survive host restart and deliver once after all ownership, interruption, checkout, configuration and scope gates pass. Claimed or uncertain starts still fail without resend, and external threads and runs stay untouched. |
| GET /api/work/{id} | Rune opens the full assignment, worker references and execution state. | Five assignment responses matched TypeScript on a copied store, including an ID with a plus sign, a slash and a non-ASCII character. |
| GET /api/coordinator/activity | Rune pages through coordinator events. | With 53 saved events, Blood matched the TypeScript recent, earlier and later pages of 50, 3 and 3 items. Native activity requires an exact local thread and run. |
| POST /api/agent/dismiss | Rune deletes a finished project worker. | Blood rejected active work and repeated a successful dismissal without a second deletion event. Both shared and isolated offline workers retained their files. |
| Active worker Stop | Rune posts to `/api/agent/stop` | Blood sends a scoped Codex interrupt and checks the run for up to one second. Two identical POSTs produced one provider interrupt. GET observed pending and confirmed states. |
| GET /api/act-as | Rune requests its project channels and current worker activity here. Blood formerly had no route. | Four registered projects matched TypeScript IDs, names, folders, pins, millisecond timestamps and order. Direct project turns, queues and native worker relationships come from V2 projections. |
| POST /api/persona-chat/read | Record a read receipt for the latest channel reply | A paired request cleared the project unread marker. A stale reply after replay and a different environment both returned false. |
| POST /api/preferences | Rune could read preferences from Blood but could only save them through Node. | Blood checks settings write access and saves appearance, reply settings, favorites, worker and project defaults, and instruction history. |
| GET /api/state?native=1&messages=1 | Rune reads its model choices and saved preferences here. The Blood host previously returned 404. | The native snapshot includes a bounded message page, selected model, public provider descriptors, reasoning levels, audio capability, session state and composer preferences. |
| POST /api/project-chat/model | A model change on an existing project previously prevented dispatch. | Four native turns on one thread used offline, alternate, alternate and offline. The two alternate turns sent high reasoning effort. Two retries produced no extra provider starts. |
| POST /api/chat/catalog and /api/chat/selection | Provider discovery, selection and initial handoff | A fresh host can discover local Codex models and start one native conversation with an explicit selection of any of the four Codex access modes. Rune can change the model and reasoning level on that conversation. Existing sources need a separate handoff. |
| New messages after an interrupted turn | Main chat requests start immediately, project chat follows the queue | A new main request can pass verified holds. Project follow-ups inherit an existing hold and appear in Rune with their client request IDs. |
| POST /api/chat/interrupt | Stop a submitted message or the displayed chat turn | Blood verifies the main session or project conversation, interrupts the exact active run and holds queued work |
| Replies | Main message and persona conversation references | Blood accepts Rune’s native reply IDs, verifies completed assistant responses and stores a bounded quote for local Codex turns and follow-ups. |
| Active chat follow-ups | Automatic steering and queue fallback | Previously all follow-ups queued. Main and project chat now send eligible text to the active Codex turn, preserving independent receipts and one primary reply. |
| POST /api/message and GET /api/messages | Main coordinator intake, work and transcript | Native plain text turns, queued follow-ups, work receipts, tracked sends and cursor paging on a fresh local Codex session |
| Composer context | Saved context references for main and project chat | `/api/message/context` validates user-only records and expands linked thread, terminal and other references in the provider prompt while transcripts keep the literal message. Retries reject changed context and duplicate records. |
| Restored main chat uploads | A copied host database alone left file-backed messages without previews in Blood. | Three valid attachments from a TypeScript Store backup retained their original IDs and order. Six downloads across two launches matched the source bytes after the photos directory moved away. |
| Rune files and recordings | Blood previously accepted images only. | A 52,428,800-byte file downloaded unchanged. One more byte returned 413. A binary file and a 46-byte WAV reached the offline Codex child together once across two identical submissions. |
| Rune image uploads | The host accepts prepared images and files. Blood previously rejected all chat attachments. | An offline 10-byte PNG signature fixture round-tripped byte for byte. Two identical main requests produced one provider start. A queued project image retained its preview before and after delivery. |
| POST /api/project-chat/message | Project bot conversation and handoff | Previously unavailable in Blood. Direct local text, ordered follow-ups, durable receipts and transcript reads now work for an existing native session. |
| Worker controls | Rune posts to `/api/agent/native-control` | Blood supports `read`, `cancel-queued`, `send-queued-now`, `pause`, `resume` and retirement of an exact pause via `stop` for locally owned workers. Previously all queued messages required a separate turn. The offline check promoted four messages across two turns and exposed three unconfirmed deliveries through Rune’s worker controls. |
| Resume | Tot worker control and Orchestrator V2 manual continuation | Previously, two queued messages blocked resume. The offline HTTP fixture now starts one continuation and then delivers both messages in order. Three resume requests delivered one continuation. |
| Project browser | TypeScript selects a checkout and reads files and Git changes | Blood verifies local checkout and worker ownership, serves files, images, changelogs and chat HTML, and reads working tree and branch changes. |
| Desktop actions | WorkArea binds a chat request to its sending window | Blood registers and renews windows, binds main and project messages, and handles polling, checks, acknowledgements and receipt reads for native main chat actions. |
| Worker transcript | Rune requests message windows from the TypeScript host | Blood serves local worker text from V2 projections at `/api/agent?view=messages`. The compiled test read both messages after restart, one per directional page, and a partial reply from an interrupted run. Foreign environments and private chat roots returned 403. |
| Worker activity | Rune reads `/api/agent?view=worker-progress` and `/api/worker-activity` | Blood previously rejected the activity view. The offline host now returns local message and activity windows, plus details for commands, file edits, checkpoint files, stop requests, steering notices and transport errors. |
| Codex stdio | CodexAdapterV2 | Text, file, image and audio inputs over a child process. New and resumed threads each replayed a corrected final answer. A third scenario refused a mismatched native thread. |
| Per-run Codex token accounting | CodexTurnTokenUsage and run-usage receipts | Blood previously discarded `thread/tokenUsage/updated` frames and wrote zero `run-usage:*` receipts. Terminal `provider-turn.updated` events now persist `turnTokenUsage` (`complete`, `partial`, `unavailable`) and sync exact idempotent `run-usage:<sha256>` receipts into the host across main chat, project chat and delegated workers with restart recovery. |
| Live Codex context-window usage | `src/chat/context-usage.ts` and Rune context meter / tab (`/api/messages?view=context`, `/api/agent?view=context`) | Blood previously rejected `view=context` on both routes and never persisted live `tokenUsage` on running provider turns. Active `thread/tokenUsage/updated` frames now update `tokenUsage` live (preserving per-run `turnTokenUsage`), serve Rune’s lightweight `meter=1` and full breakdown reports with native Codex rollout replay and symlink-safe fallback, handle unavailable limits and conversation switches, and keep external identities untouched. |
| Provider management | `src/provider-maintenance.ts` and Rune Settings → Providers (`/api/providers`, `/api/providers/check`, `/api/providers/update-checks`, `/api/providers/settings`, `/api/providers/create`, `/api/providers/remove`, `/api/providers/update`) | Blood previously had zero `/api/providers*` routes and hardcoded a single `"codex"` instance using `TOT_BLOOD_CODEX`. `providers.blood` now persists durable provider configuration (`provider-registry`, `provider-snapshots`, `provider-update-check`, `provider-executable-policy:*`), probes built-in and custom `codex` and `claudeAgent` instances outside DB locks, integrates `binaryPath`, `homePath` (`CODEX_HOME` / `CLAUDE_CONFIG_DIR`), tokenized `launchArgs`, `displayName` and `enabled` into `/api/state`, `/api/chat/catalog`, `/api/chat/selection`, `/api/preferences`, `/api/project-chat/model`, `/api/usage/limits` and native turn execution, preserves unknown-driver entries and redacted `customModels`/`environment` settings, enforces scope/host-control/active-run protections, and refuses unsupported `/api/providers/update` honestly with 409. |
| Claude Agent provider | `ClaudeProvider`, `ClaudeAdapterV2`, `ClaudeModelCatalog`, `ClaudeTurnTokenUsage` | Blood previously reported `claudeAgent` as an unsupported driver with zero probing, selection or execution. `claude_provider.blood` and `claude_transport.blood` now support built-in `claudeAgent` and custom `claude-*` instances (`TOT_BLOOD_CLAUDE` or configured `binaryPath` with `CLAUDE_CONFIG_DIR` isolation), version-filtered model catalogs and multi-option compilation (`effort`, `contextWindow`, `fastMode`, `thinking`), V2 main chat, project chat and isolated worktree workers over `stream-json` stdio, `can_use_tool` permissions and `AskUserQuestion`, SDK MCP `tot` tools, live context meter and `run-usage:*` receipts, `--resume` continuity, clean-EOF interrupts and restart durability alongside Codex and untouched external identities. |
| OpenCode provider | `OpenCodeRuntime`, `OpenCodeAdapterV2`, `OpenCode2Server`, `OpenCode2AdapterV2` | Blood previously treated `opencode` as an unsupported driver with zero probing, selection or execution. `opencode_provider.blood` and `opencode_transport.blood` now natively support both OpenCode 1.x (`>= 1.14.19`) and OpenCode 2.x (`>= 2.0.0`) over Blood's `std.sys.Net` HTTP/1.1 + SSE client, covering local spawned `opencode serve` (`TOT_BLOOD_OPENCODE` / `binaryPath`) and external `serverUrl` + redacted UTF-8 `serverPassword`, provider/model flattening (`providerID/modelID`, `subProvider`, `variant`, `agent`), ephemeral loopback HTTP MCP bridging (`tot_projects`, `worker_t3_thread_launch`, project lead & worker terminal tools), V2 local main chat, project chat and isolated worktree workers, live permission/question/form handling with path/symlink guards, live context meter and `run-usage:*` receipts, session continuity, `/api/chat/interrupt` abort and restart durability alongside Codex, Claude Agent and untouched external identities. |
| First turn | OrchestratorMessageDispatch and EffectOutbox | Seven events and one pending provider start. A failed outbox insert left zero command events. A retry after reopening created no duplicate start. |
| Queued follow-up | OrchestratorMessageDispatch and indexed projections | The compiled worker delivered two queued messages in order after an immediate follow-up. The final message stayed held. The previous Blood worker only executed the first turn. |
| Workspace registration | Project add and create-workspace | Canonical paths, private directories, deterministic IDs and context seeds. Two registrations produced two events after alias and restart retries. |
| POST /api/projects/context | Project instructions and documents | Control-only reads and revision-checked edits, including document validation and restart persistence |
| Remaining routes and execution | Existing host and bundled server | Unimplemented |

### Host and devices

Rune reads three views together. Previously the complete machine request returned 501 and the other two routes were absent. The Blood host now serves all three on loopback.

| Request | Checked behavior |
| --- | --- |
| `GET /api/machines` | The instance header, host release, current device, permissions and public device records match the selected host. Token hashes stay private. The smaller `?identity=1` response remains separate. |
| `GET /api/environments` | Reports the native worker, saved remote slots, project and assignment counts, pending authorization expiry and historical registrations. Reading the registry does not contact remote machines. |
| `GET /api/host-links` | Computes grant and origin availability from stored links. Omits credentials, device IDs and raw scopes. |

The local owner and full-control devices can change launch eligibility through `POST /api/environments/local` and `POST /api/environments/enable`. Disabling local work blocks fresh project messages, delegations and resumes. Accepted requests retain their receipts. Historical slots cannot be enabled for new assignments. A remote flag does not transfer existing runs or select a different execution server.

Run `python3 backend/blood/host_connections_fixture.py /absolute/path/to/tot-host` with a compiled host for the disposable pairing and retained-work checks. The fixture tests wrong-instance and revoked grants. Private network provisioning and host-link connection or removal still need implementation. No remote availability probe runs in these views.

### Browser sessions

The development listener stays on loopback. With an explicit `TOT_PUBLIC_ORIGIN` such as `https://tot.fixture.ts.net`, the host accepts the private proxy’s matching Host, forwarded host, HTTPS protocol and forwarded client address. Forwarded requests require pairing. Previously the listener rejected all forwarded requests. Browser exchange now sets a Secure, HttpOnly, SameSite=Strict device cookie. The host checks device scope, instance, origin, expiry and revocation on subsequent requests and rechecks active streams. Supplying bearer or instance headers disables cookie fallback.

Run `python3 backend/blood/browser_fixture.py /absolute/path/to/tot-host` to exercise the HTTP handoff with disposable credentials. It covers malformed origins, forwarded headers, one-time exchange, read and control scopes, cookie renewal, expiry and a live stream closing on revocation. This simulates the proxy headers on loopback. It does not start a TLS proxy, connect a physical device or enable private networking in the desktop package.

Run `python3 backend/blood/private_network_fixture.py /absolute/path/to/tot-host` for the offline HTTPS check. Two local TLS proxies use temporary certificates and separate host databases. Previously the host omitted the instance header on some paired routes and could renew a cookie on self-revocation. The test checks browser and native pairing, exact-origin preflight, instance headers, device permissions and cookie removal from rejected responses. Four streams ran across two hosts. Revoking access on the first closed its three streams while the second host remained accessible. The proxy reproduces the forwarding contract locally. The Go tailnet service and physical clients were not exercised.

### Local desktop package

The local `--blood` build puts Rune and the Blood executable in the same desktop archive. It uses `out/blood-desktop/` for Cargo, staging, archives and artifact records. Release and snapshot builds retain their existing host. The local archive is for isolated tests only. Its native setup cannot migrate an existing installation.

| Linux x64 | Regular desktop build | Local Blood build at `538033e71` |
| --- | --- | --- |
| Host command | `bin/node` with the JavaScript host | `bin/tot-host` (5,294,432 bytes) |
| Execution server | Separate `runtime/tot-chat` distribution | Runs inside the host |
| Host files in ZIP | Includes Node and the execution distribution | Five files, including the manifest and notices |
| Desktop ZIP | No matched baseline measured | 53,772,042 bytes |

From a clean checkout with locked dependencies available, build the Linux archive and run the packaged owner in a disposable home and network namespace. The test needs Linux user namespaces and `ip`. Only loopback is enabled. It extracts the launch files from the ZIP, verifies the hashes and starts the actual Rune supervisor with an offline provider. It exercises fresh setup, a held chat turn, refusal to quit while busy, completion, idle shutdown and reopening without replay. It does not open the graphical window.

```sh
node scripts/desktop-build.ts linux-x64 --blood
unshare --user --map-root-user --net sh -ec '
  ip link set lo up
  python3 backend/blood/desktop_fixture.py out/blood-desktop/desktop-artifact.json
'
```

### Native host staging

The installed host still launches `bin/node` and maintains a separate chat service. The staged Linux x64 build at `eace7ca81` ran the HTTP host and execution store in one Blood executable. Its staging directory measured 5,284,510 bytes with `du -sb`, including licenses and metadata. The binary linked system SQLite, libc and libm. This excludes provider executables. Bun is used at build time.

From a clean checkout with the locked Blood dependencies cached, run these commands at the repository root.

```sh
stage=$(mktemp -d)
TMPDIR="$stage" bun scripts/stage-blood-host.ts "$stage/host"
python3 backend/blood/service_fixture.py "$stage/host"
```

The fixture starts the executable from the staged directory with a fixed loopback port, release metadata, a private disposable data directory and an offline Codex peer. It verifies the instance and environment across two launches, repeats chat setup without clearing selection and closes the supervisor pipe to stop each child. It checks rejection of malformed metadata, legacy state, a competing process and missing or empty execution databases.

Staged mode requires `TOT_HOST_RELEASE=1`, `TOT_PORT`, an absolute `TOT_BLOOD_CODEX` and an absolute `TOT_DATA_DIR`. With `TOT_APP_SERVICE_LEASE=1`, EOF on stdin ends the service. The private directory retains the development filenames `tot-dev.sqlite` and `tot-dev.execution.sqlite`. Use only disposable native data. There is no installed-store migration here. Native chat setup reports null for the separate service unit, endpoint and upstream revision. The regular desktop package still includes the Node host.

For a fresh native bundle, Rune checks the executable against the package SHA-256 digest and reserves the default port 4317. The digest detects mismatched files within the bundle and does not authenticate the publisher. Blood initializes both stores and the provider catalog before listening. It generates a service configuration with pinned instance and environment IDs. Rune starts that command privately and publishes the service and receipt only after the loopback identity matches. Subsequent launches verify both IDs before database initialization or recovery.

The isolated Rust test `native_host_fresh_setup` uses `TOT_TEST_BLOOD_BUNDLE` and `TOT_TEST_CODEX_PEER` with a disposable home and an ephemeral port. It checks legacy-state refusal, corrupt bundle and provider failures, receipt permissions, repeat setup refusal and reopening through the saved unit. Existing installations, upgrades and rollback across versions still require migration work. If verification fails after startup, Rune stops the setup process and preserves the new state for recovery.

Rune’s supervisor recognizes a released `tot-local.service` with the single absolute command `<cwd>/bin/tot-host`. It closes the lease on normal stop and retains the existing 30-second fallback for a stuck child. A stale PID and shared executable path cannot identify a specific native data directory, so startup relies on the native state lock. The isolated Rust supervisor test `native_host_reopens_under_rune` uses `TOT_TEST_BLOOD_BUNDLE="$stage/host"` and starts and stops the staged host twice through the supervisor socket. Both launches returned the same identity on Linux x64. Rune now asks a supervised native host to quit over a private socket on stdin. Blood checks the exact instance and environment, chat ownership, unfinished runs, inputs, provider effects, terminals and pending stops under both database locks. It pauses HTTP intake during the decision. Only an idle host with owner confirmation stops. The execution store blocks new result delivery until the next startup. The legacy service keeps its existing quit helper.

The staged fixture holds an offline chat turn open, verifies refusal and lets that same turn finish once. It also checks held and running project records, a pending decision, a cancelled quit and a confirmed quit followed by a reopen. These checks use disposable native stores. They do not establish safe shutdown for every imported provider session or background integration.

At revision `eace7ca81`, 69 of 206 distinct literal `/api/` paths compared with `url.pathname ===` in `src/server.ts` also appeared in Blood router registrations. This inventory excludes dynamic paths and does not measure method, authorization or response parity.

### Reproduce the comparison

Use [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19) and the repository's Node version. The build requires SQLite development headers and a library with FTS5 and JSON support. The bundled Blood SQLite implementation could not open the full host fixture, so the host links system SQLite. From the repository root run

```sh
cd backend/blood
blood build --release -o ./tot
node compare.mjs ./tot
node compare-photos.mjs ./tot
node compare-workbench.mjs ./tot
blood test --release -k "bench"
blood test --release -k "event store"
blood test --release -k "project dispatch"
blood test --release -k "thread dispatch"
blood test --release -k "first turn"
blood test --release -k "Codex transport"
blood test --release -k "channel workers"
TOT_TEST_HOST="$PWD/tot" blood test --release -k "compiled"
```

The comparison starts the Blood process in a temporary directory and uses the original TypeScript store as the reference. It checks response data, opens a full database backup from a fresh TypeScript store, restarts the process, and compares the final stored JSON including deletion history. It also checks local pairing, revocation, memory views, redaction, profile corrections and export. It exercises recovery with synthetic keys, checks pins against SQLite and compares project-scoped conversation searches with the original host. It does not launch the desktop or measure performance.

The native event test uses an in-memory database. The project test reopens a temporary database, retries accepted and rejected commands, forces a projection failure and verifies rollback, then rebuilds the projection. The host dispatches creation. Editing and deletion still need service integration, including child-thread deletion. Blood 0.0.19's default test link failed on a thread-local arena symbol on Linux. Release mode passed. On Linux x86-64 the same issue affected the upstream hello example. Both test and run passed with BLOOD_QUERY_V2_COLD=1. The development host uses tot-dev.execution.sqlite and tot-dev.execution for project state. A new host initializes a local environment. Registration refuses mismatched restored environments. Repository enrichment, discovery notifications and client-driven thread launch remain outstanding.

For manual development, run the binary from a disposable directory. It prints the local origin (set TOT_BLOOD_PORT for a stable loopback port), creates tot-dev.sqlite in its working directory and accepts writes with a matching Origin and X-Tot-Request set to 1. Use synthetic data only. Local processes are trusted. Bearer grants are scoped to the exact loopback endpoint and instance. Invitations expire after five minutes or at shutdown. Remote origins and forwarding headers are refused. Do not expose it remotely or use a live database. Recovery is disabled without a development-only tot-dev.gateway.key in the working directory. The harness creates that file in its temporary directory. Recovery currently requires an exact stored binding, refuses legacy unbound owners and keeps manual holds in force even for bounded changes.

The thread check uses synthetic native IDs and no provider connection. It exercises atomic rollback when the same provider thread is claimed twice, timestamp ordering and a per-thread replay. The dispatcher is internal. It still needs the chat launch path, rejected-command receipts, queue policy, other providers and broader replay support. The queue check uses a synthetic running turn with an existing provider thread. The persistence step expects a selected provider and handles the case without a checkpoint scope or steering. Unsupported event types abort the replay transaction.

The first-turn check selects an adapter explicitly and uses a new thread. The internal transaction handles a direct start with an unchanged model. It records a checkpoint scope. The worker captures the Git baseline before starting the provider. The test claims the start locally, simulates loss of the owning process and explicitly invokes recovery. The unfinished start and interrupt were cancelled. A checkpoint claim was requeued. Host startup takes an exclusive file lock and reconciles locally registered Codex starts. Other effect types still need startup integration. No live model requests were made.

The Codex test requires Python 3 for an offline child process fixture. Blood owns the pipe, framing, request IDs, dispatch, state transitions and streaming. The test splits a UTF-8 sequence across writes, interleaves a server request and notifications, and checks the final text, provider references and checkpoint request after replay. No Codex account or live turn was used. The host worker supports one Codex turn at a time. Interruption of nested work, resuming before a native provider binding exists and resuming with queued messages still need integration. Approval requests currently get a method error. Rich items, attachments, gateway-authorized threads, model options and rollback need further work.

New local Codex main conversations can call `tot_projects` and `worker_t3_thread_launch`. The catalog exposes titles and IDs for current local registrations. The host resolves the checkout and verifies the original human message, active run, session generation and access mode. A launch starts an ordinary V2 project thread with a durable link to the originating chat request. The project thread has its own lineage root. The test covered the registered folder and a linked Git worktree, checked the active worker in Rune’s agent inventory for the isolated case and replayed the completed thread. It rejected a foreign project, access escalation, a child-only tool, a changed retry and both tool calls attempted by the report itself.

The launch tool currently accepts a bounded task and title directly. The TypeScript workflow for preparing briefs, steering existing owners, resolving dependencies and reviewing results in main chat still needs to be ported. Existing native sessions created without these tools may need a new conversation to receive them.

New native project conversations advertise delegate_task at Codex thread creation. A tool call must match the running provider turn and its registered project, environment, parent thread, run and workspace. The host checks an explicit Codex target, the original user’s model request, project memory, worker settings, workspace memory and the lead model in that order. It reads the user’s original project message from the accepted run. Generated task text cannot override the saved default. An explicit Follow Tot bypasses workspace memory. An unmatched saved model prevents dispatch.

The compiled offline test sent one project message over HTTP. A foreign turn, access escalation, hidden model and changed task with a reused ID were rejected. A matching retry returned the original IDs. Rune’s channel API exposed the pending child. Changing preferences before delivery preserved the accepted model choices. After removing one simulated host ownership record, delivery restored the missing owner and retained the siblings. All three turns completed, replay preserved parentage and control rejected a foreign environment.

Previously all children ran in the registered checkout. The fixture now runs one there and two in separate linked Git worktrees on new branches from a clean local HEAD. It forced the dispatch transaction to fail after checkout creation. Retrying used the same reserved thread and verified checkout. The primary branch remained main. Separate tests rejected dirty and aliased roots, existing branches and existing paths. A failed Git operation may leave a reserved directory or branch for inspection.

The previous loop ran one provider turn at a time. The offline fixture measured four running turns together across main chat, the project lead and two isolated workers. A shared worker waited for the lead to release the checkout, then finished while the isolated workers were still running. An alias of an occupied checkout was unavailable. A conflicting provider message failed its turn and the next request completed. Shared project workers and project leads remain read-only.

An editable worker requires an applied grant of at least auto-accept-edits, an explicit `readOnly: false` request and worktree isolation. The host checks the registration, owner, Git branch and linked checkout again before turn delivery. The Codex request specifies the isolated checkout as its writable root and disables network and temporary-directory access for writes. The offline provider changed one tracked file in the worktree. After replay, the two Git checkpoints contained the original and edited file respectively. The staging area and registered checkout stayed unchanged. In a separate run the test removed the saved grant during provider startup. The worker received zero turn requests and the chat received one failure report. This tests the protocol and host authorization. Actual provider sandbox enforcement, full result review and live provider verification remain open.

### Project result review

The project lead’s Codex tools include `delegate_task`, `tot_project_review`, `tot_project_files`, a read-only `tot_terminal` `t3_thread_organize` and `tot_project_apply_worker`. New project assignments require either `quick` or a structured outcome. Blood saves the criteria with the assignment and sends only the task text to the worker. The child message ID identifies the task across retries.

The lead can inspect a completed worker during the original active lead turn. The host checks the current delegation, latest worker run, project registration, ownership, holds and pending decisions. Execution evidence can include a recent file change and successful command output. Direct proof requires a successful file or terminal read after inspection. The receipt stores IDs, timestamps and findings without copying the excerpts.

Run `python project_review_fixture.py /absolute/path/to/host` from `backend/blood`. The compiled host and offline provider used a real isolated Git worktree. The lead could not read the primary checkout before inspection. An early acceptance attempt created zero review receipts. After reading a primary-only file, the lead accepted with one finding and one evidence ID. The same decision succeeded on retry, a changed finding failed and one receipt remained.

The previous Blood host could accept or block a result but could not send a correction. The same fixture now exercises two corrections on one worker. It recorded three completed runs on the same provider thread in the same checkout and exactly one main-chat notification for the final run. Each correction used the TypeScript request ID format, preserved the original criteria on the parent and sent only the correction text to the worker. The lead had to inspect each new result before accepting it. Exact retries returned the existing receipt. Changed retries and a third correction were refused.

The fixture also removed the host ownership record and restored the prior inspection state in a disposable store to simulate a missing host commit. Retrying restored the accepted records without a fourth run. In a separate scenario a stop during provider resume prevented the correction from reaching the worker. The compiled host passed five offline Codex scenarios across read-only and editable workers. The editable worker changed a tracked file over three turns in one isolated checkout. Reading the four ready checkpoint refs by thread and run reproduced the baseline and all three versions. The primary file stayed unchanged and the worker index stayed unstaged. Revocation before the first correction preserved the initial edit.

With the previous build, a worker finishing after its project lead produced zero follow-up turns, zero review receipts and one main-chat report. Three additional offline scenarios cover delayed completion. With the new build, a read-only result resumed the same lead once, recorded one acceptance and sent one report. An editable worker completed three successive runs, each followed by one read-only review on the same lead thread. The three delivery generations matched the three worker run IDs and produced one final main-chat report. A stopped lead produced zero additional runs during the one-second observation after completion.

The host checks the original human input, current grant and exact worker ownership again before resuming the lead. These turns allow review, file reads and settlement of the exact accepted worker. Pinning and new delegation require a direct turn. A correction reuses the worker’s existing permission and checkout. A lead waiting for its own Git capture retains the worker grant. Other waiting states do not.

The host dispatches one structured task per review. Multi-task batching, retry after a failed provider start, integration from read-only follow-up turns and reads at a Git revision remain open. A finished review turn without a decision falls back to main-chat reporting. Existing provider sessions may lack the new tools until their next thread creation.

### Local worker integration

Previously the project lead had no integration tool. The Blood host now accepts a local fast-forward on a direct full-access lead turn. It checks the original assignment, latest completed run, review decision for structured tasks, registered root and isolated checkout. The provider supplies the worker thread ID, full local branch ref and both commit IDs. The host checks those again under the application locks before Git runs. This does not lock out independent Git processes.

In a disposable repository the compiled host refused six attempts before integration, covering missing acceptance, local edits in either checkout and stale branch or commit values. The accepted call advanced the primary branch by one commit changing one tracked file. A retry returned `already-applied` with no further change. A separate Git test rejected divergent history and configured merge options. The tool never pushes, switches branches or resolves conflicts. Automatic follow-up turns remain read-only for Git.

### Background notifications and unfinished requests

The earlier Blood worker loop delivered local results but did not schedule unfinished-request checks. The host now records pending notifications and runs a read-only check when the current reply has finished. The compiled offline fixture observed zero checks during the held reply and one afterward. The user saw the reply and follow-up without the internal instructions.

A second fixture paused delivery with two worker results pending, dismissed one worker, restarted the host and held the next user reply open. No notification started during that reply. One worker update followed it. A second restart produced no duplicate. The external report and wake records retained their original values.

With `TOT_TEST_HOST` pointing at the compiled host, run `blood test --release background_work_tests.blood background_runtime_tests.blood` from `backend/blood`. These tests use temporary stores and an offline Codex peer. Advanced lifecycle actions, direct fact cards, budget checks and external thread watches remain outstanding. Live provider behavior is unverified.

### Ordered requests

Previously the Blood host rejected the `order` action on `tot_requests`. A verified user turn can now read the plan, retrieve four full items per page, replace the plan while retaining its history, or change one gate by ID. Changes require the current version and a quote from that user turn. Recording a plan starts no workers.

The offline provider saved five tasks and retrieved pages of four and one. Cancelling one left four visible in the summary. Its revision increased to two while its neighbor stayed at one. The host rejected omitted IDs, duplicates, conflicting retries, stale versions, invented evidence and an automated turn attempting to change the plan. A separate SQLite reopen test preserved the original receipt, verified a deferred assignment’s resumption evidence and kept a stopped worker stopped.

This port limits edits to current user evidence and local assignments. It does not grant authority through a focused older request. The compact summary hides cancellations and completed direct outcomes with matching revisions. The background loop now sends the next eligible item to an idle local chat after worker notifications and unfinished-request checks. It verifies source evidence, session identity and prerequisite receipts. Worker prerequisites also require the latest completed local V2 run and no pending inputs.

Previously a saved plan alone produced no continuation. In the in-memory test, a completed first item and a second item requiring confirmation produced one server notification. Restoring the plan without its delivery receipt still left one notification and one original user message. A foreign worker environment, stale epoch, missing run, unverified input, pause and deferred gate each prevented delivery. Run `blood test --release background_work_tests.blood ordered_work_tests.blood` in `backend/blood`. This verifies dispatch and reconciliation. The compiled host now exposes `tot_task_activity` for direct completion and revision checks. The offline provider recorded the first item as done, launched exactly one worker from the next authorized turn, received its result and asked before a third step. The check-gated turn could not launch a second worker. Previously the continuation could only notify chat. Full worker lifecycle and shipment assessment and live provider behavior remain unverified.

From `backend/blood`, set `TOT_TEST_HOST` to an absolute path to a disposable release build and run `blood test --release task_activity_tests.blood ordered_work_tests.blood background_work_tests.blood`. These tests use temporary stores and an offline provider.

### Worker settlement

The local host supports `settle` through `/api/agent/native-control` and `settle` or `pin` through the project lead. The lead must own the assignment and have accepted the latest structured result. New quick assignments carry an explicit flag so a missing review record cannot bypass that check. Client settlement requires the current environment and latest run. Settlement retains history and the Git checkout. It detaches only the worker’s local session binding.

| Offline case | Previous Blood build | Current Blood build |
| --- | --- | --- |
| Read worker after two corrections | No `canSettle` field | Latest run eligible, original run ineligible |
| Settle the latest run | HTTP 400, zero settlement events | HTTP 200, one event including retry |
| Worker review blocked | Plain completion text | Gap reported, thread remains open |
| No decision for the latest result | Plain completion text | Verification still needed |

The compiled fixture covers eleven scenarios, including a pinned worker that rejected settlement and an editable worker settled after two delayed corrections. Focused event tests check snapshot freshness, queued work, usage limits, retry and projection replay. The host defers settlement for unsupported live external provider bindings. Earlier quick assignments without explicit evidence of their type cannot be settled by the project lead. The client can still settle an eligible worker by exact run.

### Main chat access

Previously the Blood host saved two access choices and always opened main chat in read-only mode. The offline provider now checks the sandbox, approval policy and reviewer on thread creation or resume and again on each turn. Four consecutive user turns shared one native thread, with three durable `thread.runtime-mode.set` receipts. The final switch restored approval-required mode. Replaying the execution events preserved the selected thread.

| Explicit selection | Codex sandbox | Approval policy | Reviewer |
| --- | --- | --- | --- |
| approval-required | readOnly | untrusted | user |
| auto-accept-edits | workspaceWrite | on-request | user |
| auto | workspaceWrite | on-request | auto_review |
| full-access | dangerFullAccess | never | user |

A fresh development host still requires an explicit choice. A model-only change cannot raise the grant. Older development stores that saved auto-accept-edits for workers while main chat remained read-only require explicit reselection on an idle session. A simulated lost host write recovered a single execution event. Worker notifications run read-only even when the human conversation has a broader grant. Delegated edits still require a verified isolated checkout.

These checks used disposable stores and an offline provider. Live provider enforcement remains unverified. The managed terminal check below uses an offline provider.

### Direct project access

A direct project message applies the selected access mode to an idle project lead. Changes use the V2 runtime-mode command. Each accepted message records its session, epoch and mode, including messages waiting in a queue. Launch checks the registered checkout, current grant, exact user input and delivery receipt again before sending the turn. A legacy input without a recorded grant can only run in approval-required mode.

The same offline peer recorded the following Codex turn policies on two compiled Blood hosts. Each run used one project thread and one provider binding.

| User selection in order | Previous host | Current host | Current reviewer |
| --- | --- | --- | --- |
| approval-required | readOnly | readOnly | user |
| auto-accept-edits | readOnly | workspaceWrite | user |
| auto | readOnly | workspaceWrite | auto_review |
| full-access | readOnly | dangerFullAccess | user |
| approval-required | readOnly | readOnly | user |

The previous host recorded zero mode changes. The current host recorded four. In a sixth request the fixture revoked the ceiling while the peer was opening the conversation. The run failed before the host sent the turn. Reproduce the current checks with `python project_mode_fixture.py /absolute/path/to/host` from `backend/blood`. The peer checks the policy sent over stdio. Live provider enforcement remains unverified.

### Live decisions

Rune reads blocking and optional questions through `/api/pending-input` and main-chat, project lead and isolated worker permissions through `/api/coordinator/status`. The respective answer routes require `approvals:answer` on paired devices. The host verifies the running local turn and ownership before showing or answering a request. Questions require the saved schema hash. Permission decisions are limited to accept once, decline or cancel. The host rejects secret prompts, session-wide grants, expanded permission requests and commands that fail its activity filter.

Project lead and worker permissions appear separately under `workerPermissions` so older clients cannot mistake them for main-chat decisions. Rune posts a single decision to `/api/worker-permission/answer` with the exact environment, project, thread, run and request key. The project lead requires a current direct input and matching session grant. A delegated worker must still have an active edit grant and a verified isolated worktree. Rune displays the current command and working directory or the recorded file changes and patch. Both clients and the host filter out policy amendments and unsupported choices. The command fixture used the local environment and accept/cancel choices from the bundled Codex replay. The host rejected decline when it was unavailable.

The offline check changed each of the five target identifiers separately. All five attempts returned 409. The main chat endpoint also rejected the worker key. Three out-of-scope patch paths were refused. A second run replaced the file with a symlink after the card appeared. The worker failed before receiving approval and the registered checkout retained its original file. These tests exercise the host and simulated provider protocol. The provider did not run shell commands. Read-only delegated workers remain ineligible. Project decisions are bound to the exact live item and allow one response.

Blood uses the provider’s `isBlocking` flag. Missing flags keep the previous blocking behavior. An optional question stays answerable until the provider withdraws it or the turn ends. The host ignores deprecated timeout hints. In the compiled fixture a repeated optional request produced one card, a withdrawn request rejected a late answer, and the accepted answer reached the provider once. A separate isolated worker asked an optional question followed by a legacy question. Rune’s agent inventory showed zero, one and then zero workers needing an answer.

Like the V2 dispatcher, Blood queues normal follow-ups and disables Send now while any user decision is pending on that run. An optional question allows the provider to continue its existing work. It does not allow a new message to bypass the decision.

The compiled offline provider used numeric ID 7 for a question and string ID "7" for a permission in the same turn. It received the selected option, a command decline, a file cancellation and a paired device's accept-once response. A retry delivered no duplicate response. Rune's question route waits up to five seconds for provider acknowledgement. If a write is uncertain, the host does not resend it on restart. The fixture used simulated callbacks without executing a command or changing a file. Private requests, provider-side sandbox enforcement and a full coordinator status view remain open.

Rune can now list verified local workers, browse project folders, inspect project activity and change or undo custom theme CSS. Read-only devices can list agents. The other three operations require control access. Folder sorting uses case-insensitive comparisons and may differ from locale ordering.

Each new local delegation records the original chat thread and epoch. The result queue checks the registered project, parent, worker ownership and environment again before sending up to eight completed or failed runs together. Each event carries up to 8,000 characters of the final answer and a truncation flag. The main provider receives an internal background notification only after user turns drain. Stop pauses automation until a newer user message arrives. Equal timestamps favor Stop.

In the offline fixture, three completions stayed pending while automation was paused. Restarting the isolated host and accepting a user turn released the pause. That reply finished before the report started. A deferred foreign key failure then rolled back the host commit while all three execution receipts remained linked to the same notification. The worker waited for the control work record to commit before sending the report and produced one visible update. Replay kept one background message and the provider log showed exactly three main starts. No internal event payload appeared in the five visible messages.

Manual resumes now retain the original destination and select the latest accepted continuation. A focused database test covered repeated interruptions, conflicting ownership, retry recovery and changed chat generations. The combined resume and report path still needs a provider-level check. Retained external runs, interrupted reports, large-result retrieval and unfinished-request checks need separate handling. A reported worker claim still needs independent verification before any deployment or completion decision.

The compiled worker tests need Python 3, curl and /usr/bin/git. The transport fixture starts the compiled host with TOT_BLOOD_CODEX set to the absolute path of the offline fixture and submits commands through the Blood execution store. The default host leaves provider execution disabled. The test verifies lock contention, HTTP access during a held turn, failure before initialization, transport loss, recovery after abrupt host exit and replay of partial messages. Private conversations, attachments, live subscriptions, context reports and chat submission still need their own paths. The worker currently starts a fresh process per turn and stops on unrecoverable storage errors.

The worker history check used Rune’s recent and older HTTP requests. The initial messages-only window returned eight of twelve messages. Its cursor retrieved the other four. All eight shared their activity order with the full view. New checkpoints follow the items from their run. After adding 51 synthetic checkpoint rows and a private reasoning row, the recent activity window returned 50 rows plus the preceding conversation item. The older page ended at the remaining checkpoint. The private content was absent from both the recent response and the item detail. A paired reader received the matching host instance header. A foreign environment returned 403 and revocation returned 401. This test uses the compiled host without launching Rune. Other tools, reasoning summaries, inherited timelines and live subscriptions remain incomplete.

Blood previously ignored Codex command events. The isolated provider now produced five command activities on one completed turn. Replay preserved the first terminal event despite a duplicate completion with a different exit code. A plain search with exit code 1 and empty output displayed as no matches. A declined command retained its disposition. Three other open commands stopped on interruption, disconnect and host recovery, leaving zero live buffers. The live detail check read two combined chunks and excluded a chunk for a different turn. The completed detail used the provider’s final aggregate.

Activity filtering applies to HTTP display. The execution database retains provider input and output. The offline HTTP check hid a sensitive file command and a bearer value. Blood currently hides whole fields for recognized sensitive patterns, control sequences or values above 64 KiB. Live details wait for a complete line, and output display is limited to the last 8192 characters. Shell parsing, fine-grained redaction, live output after a turn ends and broader search classification still need parity. The fixture emitted provider frames without executing the reported commands.

Blood previously skipped Codex file changes. The offline worker now replayed four file edit items from one turn. One item reconstructed a three-file patch with an addition lacking a final newline, a deletion and a rename. A single update retained its original diff and both paths. The check also covered malformed batches, a duplicate completion, a different turn, an interrupted edit and recovery after the host stopped. The HTTP detail response hid a rename from a sensitive file and a separate diff with a bearer value. The execution store retains the underlying provider data. Diffs over 64 KiB are hidden and visible previews are capped at 8192 characters. The simulated provider emitted events only. A separate Git checkpoint check read two actual changed file names through Rune’s detail endpoint.

The startup Stop check exercises a pending start and a worker blocked in thread creation. Both replay as interrupted with cancelled start effects and no prompt delivery. The transaction that records a running attempt immediately before the pipe write is the delivery boundary. After that commit, Stop records intent and waits for the native turn ID. The test verifies one interrupt after a delayed acknowledgement. When the isolated host exits before receiving a different acknowledgement, recovery records failure and never resends the prompt or guesses the provider turn. The external provider outcome in that case remains unknown.

The offline restart test queued four local messages behind a claimed start. Restarting with the provider disabled cancelled the claimed start and kept the unclaimed work pending. After re-enabling the offline provider, one message arrived exactly once. A stopped run, closed worker and missing checkout prevented the other three deliveries. Restarting again after partial output did not resend either delivered message. The external thread, run and pending effect retained their original identities and statuses throughout.

Recovery requires an accepted receipt, zero claim attempts, intact native project and checkpoint ownership, and no interruption or competing work. Persistent workers recheck the host and checkout before dispatch. The database test also rejected inconsistent claim counts, interruption receipts, mismatched checkpoint paths and settled threads. These checks cover local restart with an offline provider. Live provider recovery and continuation of interrupted work remain incomplete.

The active Stop check uses a running local Codex turn with a known provider turn ID. The fixture blocks partway through a UTF-8 character until it receives the exact native thread and turn IDs. The worker preserves the partial response across read timeouts, holds queued work and records an interrupt request. A provider acknowledgement alone leaves the HTTP result pending. A terminal notification confirms the stop. The test also verifies a quick confirmation in one POST, rejection of unrelated targets, replay and preservation of a saved worker with the same thread and run IDs in another environment. The host and execution databases commit separately. The development host can spend up to one second waiting for a stop before the caller needs to check again.

The same offline Git fixture submits a second text command on the idle thread. A mismatched native thread ID prevented dispatch and left no receipt. After replay the worker resumed the exact original thread. Five queued messages arrived while the second turn was running. Rune’s HTTP cancellation request removed the first from delivery. The next local start was published with each checkpoint, preserving the queued run and message IDs. Retried commands produced one delivery each. Four provider turns survived replay, the cancelled run kept its original ID and the tenth message stayed queued. This path requires an unchanged model, workspace and provider binding. It covers successful Codex turns submitted through the internal dispatcher. Release of independent holds, recovery after failed turns, provider handoff and client submission still need integration.

Rune’s Send now command requires both `agents:operate` and `chat:write` on paired devices. It moves an existing plain text message to the exact active local Codex turn, records the cancelled queue entry and publishes a steering effect in one transaction. The HTTP confirmation covers acceptance. A duplicate request, stale target, held queue and missing device scope were rejected. A forced outbox insert failure left the message queued. Slash-prefixed input, attachments, richer context and pending runtime decisions still need integration. Direct worker follow-ups from clients remain read-only.

Previously a failed steering request was visible only in the execution outbox. Blood now records an unconfirmed delivery on the original run and returns its latest notice through `steeringNotice` in the worker control response. In the offline Git fixture, four accepted promotions produced three native requests. One succeeded, one returned a different turn ID and one had no acknowledgement when the turn ended. The fourth was still pending at completion. The last three produced three distinct `system_notice` items with parent links and three command receipts after replay. No request was resent. Reading an unaffected run returned no warning. This check exercised Rune’s HTTP contract with a simulated provider.

Previously the project chat check inserted session settings directly. It now starts a compiled Blood host with empty temporary databases, registers a checkout and creates the conversation over HTTP. The offline Codex fixture returns two catalog pages with one visible model. The host checks account status without storing account details. Signed-out selection, hidden models, an unknown access mode, read-only device credentials and a retained provider session were rejected. A deferred constraint forced the host commit to fail after execution committed. Two subsequent selections recovered the same session with one main thread.

The development host needs an explicit access selection and a configured TOT_BLOOD_CODEX. It does not install providers, sign in or import a source conversation. Catalog requests run synchronously with a ten-second provider deadline. Full instruction synchronization, additional provider options and general handoffs remain open.

Previously Blood rejected a different model after initial setup. In the compiled main chat fixture, Rune’s state endpoint showed the requested Codex model while the coordinator kept the applied model. The running and queued turns both used the original model. Turn three resumed the same provider thread with the new model and high reasoning effort. A forced host write failure and a retry left the return switch committed in execution. After restarting the isolated fixture, turn four used the original model. Replay preserved four deliveries and exactly two model change receipts.

The compiled main chat check opens a native turn with an offline provider. A failed host commit leaves the first native start intact. Retrying restores its work record. Two follow-ups steer that same run. A slash-prefixed message queues for the next run. These four inputs produced two starts and six transcript rows across two pages. The last work record reached completion without another HTTP read.

In both chats the fixture acknowledges one steer with the expected turn ID and returns a foreign ID for another. Each follow-up is sent once. The unconfirmed input remains visible after the original turn completes. A rejected outbox write left zero main steering receipts. The host retains the one-to-one start receipts and stores additional inputs separately. A live provider binding, matching model, empty queue and no pending interruption or compaction are required for direct steering.

The execution database records the session, native run and device-bound input identity. Host work, transcript and session state reconcile on delivery, transcript reads, worker completion, checkpoint completion and startup. The host saves the highest observed run ordinal and the IDs of unfinished runs in the same transaction. This lets a held message remain pending without reprocessing every later completed run. Main chat uses read-only Codex with a short coordination instruction. Browser access, full transcript enrichment and additional notification sources still need integration.

Previously Blood rejected requests carrying a reply target. The compiled chat checks now deliver two main inputs quoting one response, including an active follow-up, and one project reply. A failed host commit left the native reference intact. Retrying with either main reply field recovered the same work and target. Changing or removing that target, selecting a user message, changing the source session or using an unknown project item was rejected.

The provider receives quoted JSON as reference material. The transcript retains the user's own text and reply ID. The offline fixture verified that an excerpt ending at a surrogate pair boundary used 1,599 of 1,600 UTF-16 units without splitting an emoji. This path covers native text responses in the current conversation. Historical external sources, grouped responses, visual references and the full reply lookup tool remain open.

Rune can now interrupt native main and project chat turns. The compiled main chat check submits a queued message ID followed by the exact session, epoch, thread and run. These two stops produce one provider interrupt. The queued message remains held, reports no ongoing work and never reaches the provider. Previously this hold blocked new main requests. A new message now completes on the same thread while the earlier follow-up stays held. The check rejects any repeated work update during a retry and history read. The project check stops by run and by message ID with one provider interrupt, then sends a fresh message on the same provider thread after the interrupted checkpoint. A mismatched epoch, a stale message, a changed project owner and a device lacking agents:operate were rejected.

The project chat check uses the resulting session. Its first five accepted messages produced three runs on one provider thread, including a queued follow-up and a paired write. A retry after removing the host receipt produced zero extra runs. A forced execution receipt failure left zero project bot threads. Changed device, text, project and conversation bindings were rejected.

A second project interruption held one queued input. A later input joined the same hold. The compiled fixture recorded six provider starts and two steering requests for ten accepted messages. Replay retained two pending rows marked held with their original client IDs. No project messages appeared in main chat. Explicit release and cancellation of held chat messages are still outstanding. Worker queue controls remain scoped to workers.

The preferences fixture checked an isolated restart, rejection of read-only device writes, invalid model options, UTF-16 name validation, favorite order, a worker reset and a partial update. The offline provider received the saved nickname, reply flags and custom instructions as user context on the next main turn. The guidance snapshot belongs to the accepted message. Steers keep the active turn’s context.

A disposable TypeScript Store started with a single legacy palette, an explicit null worker default and 20 history rows. After one HTTP update through Blood, the TypeScript reader saw the original light theme and requested dark theme, one favorite from three duplicates, the null default and 20 history entries with the replaced guidance first. Suggestion generation and full provider instruction refresh remain open.

Project settings require settings:write access. The host accepts a model and reasoning level from the current local Codex catalog, or an explicit null to follow Tot even when an older global preference exists. Each accepted project run retains its selection across preference changes. A different model or reasoning level queues behind a live turn. A matching choice can steer within the existing steering constraints. Native thread and checkpoint checks still apply.

The offline model fixture used one running turn, one queued model change and two immediate follow-ups. It reset the preference before the queued turn started, verified thread resume and turn parameters in the child process, replayed the thread and retried a previous message. Hidden models, unknown reasoning levels, foreign projects and writes from a read-only device were rejected. The native state test checked favorite models, motion, theme and exclusion of private settings, account identifiers and workspace paths. Full web state, incremental deltas, cross-provider switching and source handoff are still outstanding.

The native channel catalog reads registered project roots and current run state in one execution snapshot. A disposable four-project comparison against the TypeScript projectBots and sortProjectChannels helpers returned Zebra (pinned), Gamma (recent), Alpine and Beta. The compiled project test checked the channel before dispatch, while running with a queued message, after completion, after replay and after changing the owner mapping. The worker projection fixture returned three live workers from nine synthetic threads. It included a nested child and a main-chat worker, kept a settled worker separate and excluded a mismatched project, a disconnected parent, a dismissed worker, a cycle and a private chat root.

This covers native project channels. The catalog still needs custom personas, group rooms, teams, startup pull events, image generation activity and full task history. The worker test seeded lineage in SQLite. It did not exercise live worker delegation. Rune itself was not launched.

### Rune project management

The Blood host registered 82 routes before this change and 88 afterward. The six new routes cover project preferences, repository groups, deletion, import disconnection, icons and the workbench brief. Route counts measure registration only.

Run `python3 backend/blood/project_manage_fixture.py /absolute/path/to/tot-host` with a disposable compiled host. The fixture exercises read and control permissions, revision conflicts, repository grouping, icon caching and persistence after restart. A matching icon ETag returns 304 with the host identity. Project deletion requires an exact title and refuses active runs or retained external thread history. The fixture soft-deletes two local threads, including an archived one, and a retry deletes zero. It leaves the workspace on disk. This check uses HTTP requests without launching Rune.

### Project browser

The compiled host and TypeScript workbench functions used the same disposable Git repository. Fourteen JSON responses matched after excluding observation and generation times. The comparison fixes file modification times and includes revision fields. It covers checkout targets, two directories, text, binary and image metadata, a changelog with its file, two Git scopes with lists and patches, change totals and two HTML previews. The raw SVG bytes, MIME type and sandbox policy matched. Eleven requests were denied, including path escapes, hidden files, an unknown thread, a different environment, a foreign origin and invalid credentials.

Eight focused Blood tests exercised the project browser. A separate compiled provider fixture requested a file using a real delegated thread ID and verified that its workspace was the linked Git checkout. The comparison used a simulated thread inventory, with no external T3 calls.

File reads currently require Linux procfs to verify open descriptors. All symlinks are excluded, including links within the project. Filename ordering uses case folding and ordinal comparison. Git reads use the system Git executable, skip submodule changes and refuse configured clean filters for status and diff. The change summary inspects up to 100 projects sequentially. Large repositories and slow Git commands still need responsiveness measurements. Pull request operations, interactive workbench shells and remote filesystem access are unavailable here.

### Managed agent terminals

The main Codex chat can run local foreground commands through `tot_terminal`. Starting, restarting and stopping require full access. The supervisor checks the originating turn and workspace again before launch. Four PTYs can run concurrently. The store retains up to 64 terminals and the last 12,000 UTF-16 units of cleaned output per terminal. Stop removes history and waits up to three seconds for the PTY supervisor to finish cleanup before acknowledging closure.

| Observation | TypeScript AgentTerminals with simulated RPC | Compiled Blood host with a real Linux PTY |
| --- | --- | --- |
| Running count before, during and after | 0 → 1 → 0 | 0 → 1 → 0 |
| ANSI-colored output after cleaning | `streaming` | `streaming` |
| Stop receipt | `{"closed":true}` | `{"closed":true}` |

Run `python terminal_fixture.py /absolute/path/to/host` from `backend/blood`. The offline Codex peer exercised approval denial, a saved script returning exit code 7, duplicate calls and restart of a live child. The replacement checked that the prior PID was gone. A paired reader saw metadata but received 403 for output and stop. Both chat and controller stops returned after PID removal. The controller then received HTTP 404 on read. A separate cancellation test checked the shell and a child in another process group. The live stream fixture checks permissions and revocation.

This covers the local main chat. The host uses projected scripts. Tests cover override precedence and folded defaults, but custom server settings still need to be connected. Project targets require their own current full-access receipt in addition to the main grant. A completed project turn can host a terminal without reopening permission callbacks. In `project_terminal_fixture.py`, full-access main chat launched zero processes on an approval-required lead. After a direct full-access message, two starts reused one PTY in the project checkout. The paired control request read its output and removed the process. Delegated workers now receive a read-only terminal tool scoped to their own thread and verified checkout. They can list terminals, read output and list saved script names. Their access stays below the launch threshold. Preview sharing, idle suspension, remote terminals and cleanup after a hard host crash still need work or verification. Boot marks interrupted jobs as errors without replaying commands.

### Desktop windows

The TypeScript WorkArea and compiled Blood host each passed seven checks using disposable stores. Both returned the same three registration fields, preserved identity on renewal by window key and by token, issued a distinct second identity, returned an empty queue, rejected an invalid key and rejected an unknown polling token. Blood uses opaque 64-character tokens. Only the digest is stored in the host database.

The offline Codex fixture called `tot_open` twice with the same request and got one pending action. Changed content was refused. The compiled host served the action over Rune’s polling interface, checked the originating window, accepted its destination and returned the saved acknowledgement to `tot_open_receipt`. The project chat test also checked rollback and verified that a duplicate message could not replace the original sender.

Only native main chat can create actions through these tools. The legacy HTTP creation gateway, external browser control and remote project navigation remain unavailable. Preview links using Tot’s port are blocked even on other hosts. File targets require an existing regular file within the verified local checkout. These checks exercised the HTTP contract with a simulated provider and no running desktop.

### Live chat and worker history

The Blood listener now serves Rune's event streams alongside ordinary HTTP requests. GET /api/events?chatUpdates=1 starts with ready. Adding live=1 includes snapshots of the current main thread with verified run and message identities. Visible assistant text excludes private fact envelopes in both the live overlay and saved replies. GET /api/agent?updates=1 rechecks the environment, project and thread before sending recent history. A compact reader gets a replacement page on connect, a smaller patch when possible and a reset when the retained history changes order or shrinks.

The isolated socket check kept three streams open through an ordinary HTTP read. It observed committed changes, closed a revoked device and a deleted worker stream, and reconnected to the current reply. The initial history frame, one edited reply and a reset matched the TypeScript scopedHistoryFrame output. The edit used 433 JSON bytes for a 916-byte page. Run `python backend/blood/live_fixture.py /absolute/path/to/compiled-host` with a development binary. The fixture creates temporary databases and uses no provider process.

Local SQLite triggers count changes on the host's connection. Commits on other connections invalidate all four topic groups because SQLite's data version does not name the affected table. The listener checks for changes every 120 ms while subscribed, limits live readers to 128, and bounds queued writes per reader to 1 MiB. Slow-consumer behavior at capacity has not been measured. Main chat sends full snapshots of active turns, with paged history as the fallback for large replies. Suggestion events, terminal events, host update events, remote subscriptions and full state-feed revision parity remain open.

### Worker history and dismissal

Assignment reads omit private prompts and credential IDs. Stored worker identities take priority. Local V2 runs can supply missing observations for verified main-chat deliveries. Fallback task titles and reasoning labels still use simpler rules than TypeScript. Activity pages use existing coordinator events or the local V2 projection. Remote sessions without saved history remain unavailable.

Dismissal requires a local delegation, the current chat generation and a verified project. The host and execution databases stay locked through the idle check and deletion. If the execution commit succeeds first, repeating the request can rebuild host receipts from the deletion timestamp. Reports, paused workers and pending inputs are retired only for the matching environment and thread. A separate cleanup record retains the branch and worktree path. Automated worktree cleanup, terminal and preview disposal, and remote provider detachment remain open.

An isolated migration restored two live thread bindings to one shared Codex session and skipped a deleted worker. A second initialization kept an explicitly detached binding absent. Event replay after dismissal left the main chat attached. The compiled test used the offline provider fixture and temporary Git repositories.

### In flight

Blood now serves GET and POST /api/in-flight and the optional unfinishedWork list on /api/act-as?inFlight=1. It rechecks current project ownership and the item revision before preparing a retry draft or recording a dismissal. A draft sends no message. Dismissal leaves work and worker history intact.

A disposable TypeScript store contained four work rows, including a blocked login fix, and a separate deferred plan item. The compiled Blood host returned the same two items as TypeScript, including both revision hashes and the saved project chat. The catalog fallback returned both without controls. Preparing a retry and dismissing the blocked item twice left all four work rows unchanged. A replacement worker run invalidated the receipt in a separate in-memory test.

This comparison covers a local execution environment. Broader task history still needs shipment and cleanup receipts, contributions across tasks, private research grouping and title handling. Unusual URLs and project IDs outside the Unicode basic multilingual plane can differ. Changes to attention receipts now invalidate the activity view.

Project chat currently requires an existing session and an explicitly enabled local Codex executable. Provider launch checks the execution receipt against the native environment, project, thread, run, message and dispatch command. The selected access policy determines the sandbox. This path supplies project context without exposing gateway tools. Browser context and steering while a turn is still starting remain open. A missing predecessor returns 409 for retry.

Rune can upload files, WAV recordings and prepared PNG, JPEG, WebP and GIF images through `/api/photos`, fetch it through `/api/photo` and discard an unsent draft through `/api/photo/discard`. Main chat accepts upload IDs and project chat uses `/api/project-chat/photo-message`. The local execution database stores images as base64 and other files as SQLite blobs and claims them in the dispatch transaction. The host mirrors ordered IDs under `message-photos:`. Drafts expire after 23 hours and the next upload removes expired drafts. The offline checks rejected duplicate IDs, changed retries, reuse, cross-device submission and deletion after acceptance. The fixture checks binary transport, not image decoding or live provider behavior. Claimed main chat uploads can be imported from a disposable copy as described below. Image dimensions, PDF previews and peak memory at the aggregate image limit remain open.

For regular files, Blood supplies an absolute path in the prompt. For WAV recordings, it checks the selected model in the cached catalog before acceptance and reads the provider model list again before starting the turn. It sends recordings as localAudio items. The offline test rejected malformed WAV bytes and left both drafts unclaimed when audio support was absent. It verified that the provider could read both files under server-generated names with mode 0600 in a 0700 directory. These copies persist for follow-up turns. Retention and cleanup still need integration. File downloads include the sanitized name, declared type, attachment disposition and sandbox headers.

The isolated HTTP boundary check uploaded 204,800 repetitions of the byte sequence 0 through 255, read the result back, compared all bytes and discarded the draft. It also verified HTTP 413 for a file over 50 MiB, an image over 10 MiB and a message over 24 MiB, each by one byte. The execution database had zero remaining upload rows.

The compiled control test seeds a current chat session and worker ownership in the temporary host store. It uses HTTP to check the queue and cancel an unstarted local message. A read-only credential received 403, an operator received the exact cancellation receipt, and revocation caused 401. A foreign environment, missing ownership, direct follow-up and stale cancellation were rejected. A forced node write failure rolled back cancellation. Replay restored the cancelled run, attempt and node with one command receipt. Client submission through Main Tot or the project bot, additional active-run controls, worktree recovery and send-now remain open.

The manual resume check uses the same host control route as Rune. The initial command still comes from the internal dispatcher. An ordered-work hold and a foreign environment prevented resumption. A second worker in the same checkout produced `waiting-for-checkout` without a start. Retiring that worker’s pause blocked resumption. A forced execution write failure rolled back the new run. A successful request updated the exact work and queue records, retained the old run and preserved the other environment’s worker. A retry with the host receipt removed recovered the accepted result from execution storage. The host and execution transactions are separate. This path needs a checkpointed local Codex turn with an unchanged binding, model and checkout. Any queued entries must be locally tracked and held.

Pause records which queued runs it put on hold. Resume releases just those runs in the same execution transaction as the continuation. The offline check covered an empty queue, two eligible messages and a separate hold. With two eligible messages the provider saw the interrupted request, the continuation and both messages exactly once each. Transcript and checkpoint replay preserved submission ordinals 1, 4, 2, 3 in that execution order. The checkpoint scope uses the transcript position for snapshot numbering and retains the original run ordinal in `appRunOrdinal`. With one independent hold, both queued messages stayed queued. The queued resume case used a non-Git checkout.

The Git fixture uses a fresh repository with no commits. The staged version stayed intact while the baseline recorded the working copy and the final snapshot recorded one added line and one new file alongside fixture output. The test read both refs using the existing scope hash format, verified the branch list stayed empty and replayed the checkpoint and file records. The transport check reclaims a lost capture lease and rejects its stale owner. Only locally marked captures are eligible. Sparse checkouts, Git import filtering, rollback and full Git driver parity remain open. A repository containing the host state directory is excluded from capture.

Blood 0.0.19 lint currently reports unwired dispatch and recovery functions, catch-all error handling and a redundant clone. The release build and focused tests can pass while these warnings remain.

### Importing saved chat uploads offline

The development binary accepts `TOT_BLOOD_IMPORT_PHOTOS=1` in a directory containing a disposable SQLite backup named `tot-dev.sqlite` and its copied `photos/` directory. It takes the development lock, writes a read-only attachment archive into the backup and exits before opening the execution database or HTTP listener. The archive stores bytes and public preview metadata separately from the provider delivery queue. The original settings and stored environment, thread and run IDs stay unchanged. A normal development launch can read the restored transcript without taking ownership of its conversation.

The importer checks both sides of the message claim and reads only canonical UUID filenames in the copy. It accepts moved absolute paths by matching their basename. It refuses symlinks, size mismatches and unsupported formats. Repeating the import retains matching records. Exit 0 indicates no skipped references. Exit 2 preserves valid imports and reports skipped references. A database failure rolls back the batch and exits 1. Removing or changing the original claim hides its preview and download.

The offline comparison uses the TypeScript upload function and Store backup, exercises recovery of a missing file and forces an insert failure after one row. It checks rollback, retry, a stale claim and a symlink. The restored external session produced zero provider effects and zero new runs. Direct project chat uploads previously had no archive path because their delivery receipts live outside the main message table. The importer now checks the session, device, recipient, ordered attachment IDs, provider upload and project thread against the saved delivery. It derives the expected bot and message IDs from the original environment, project and source. Downloads require the matching receipt on every read.

The disposable comparison went from three main uploads and six exact downloads to three main uploads plus one project upload and seven exact downloads. A mismatched provider ID skipped the file, a failed receipt insert rolled back the bytes, and changing the observed run hid the file. This covers downloads by original photo ID. Restoring project and group transcripts, unsent drafts, assistant-generated media and provider session handoff remains open.

### Host and V2 store upgrades

The Blood host now records its own schema and minimum reader versions, initially 1 and 1. In a disposable startup check, an unversioned host kept its external environment, thread and run references and gained empty knowledge details. Restarting with schema 3 and minimum reader 1 preserved the added column and version. Raising the minimum reader to 2 stopped startup before pending wakes moved.

Previously the migration could convert a pre-V2 TypeScript ledger at 54 to 72. Blood now refuses pre-V2 execution stores before initializing host data. Fresh stores, native Blood V2 stores and TypeScript ledgers with OrchestrationV2 at 55 or its preview positions 53 and 54 remain supported. Shared event and receipt tables are retained. There is no automatic installed cutover.

Run `blood test --release host_store_tests.blood execution_migrations_tests.blood` from `backend/blood` for disposable upgrade, refusal and rollback checks. Installed data and rollback through the TypeScript runtime remain unverified.

### SQLite engine compatibility

Blood owns the store logic and uses the SQLite library through `sqlite.c`. We built the [pure Blood bsqlite CLI](https://github.com/anomalyco/blood/tree/b834134105379987514955195bc19143b2fcd19a/pkg/bsqlite) and compared reads on SQLite backups from the stopped disposable host. Both engines returned the same V2 environment ID. SQLite read the seeded knowledge text, while bsqlite reported an unsupported feature. On fresh in-memory databases bsqlite evaluated `SELECT 1+2` but rejected all three probes for wake key matching (`GLOB`), channel traversal (`WITH RECURSIVE`) and memory search (`CREATE VIRTUAL TABLE ... USING fts5`). A successful V2 read does not establish write or recovery compatibility.

## Remaining migration

1. Provision private networking and verify remote pairing, browser sessions and authenticated streams through the actual transport before connecting clients. [Blood's maintainers](https://github.com/anomalyco/blood#readme) warn against production use of its pre-alpha TLS and cryptography.
2. Port the remaining database schema and migrations, event streams, history, attachments and recovery. Exercise upgrades and rollback on disposable copies. Test non-ASCII tie ordering because Blood compares bytes where TypeScript uses localeCompare. The revision query currently expects canonical decimal text.
3. Port chat, providers, project execution, Orchestrator V2, worktrees, terminals, background jobs and host integrations. Preserve exact external environment, thread and run references. Verify cancellation and recovery across a host restart.
4. Compare the complete API with the Rune and mobile clients, including Host mode after window close. Measure startup, resident memory and latency under identical workloads before changing packaging or removing Node.

### Local Codex account limits

Rune previously had zero of its three account-limit routes on the Blood host. It can now read limits, refresh the reading and submit a confirmed reset credit. The local Codex app-server supplies the main account windows directly. Temporary readings expire after 30 seconds or at the first reset, whichever comes first. A failed refresh clears the reading. The response omits account identifiers, emails and raw provider errors.

Redemption requires the latest displayed credit, a provider account ID and a matching fresh reading in the same child process used for consumption. A changed account or credit balance requires another confirmation. The host keeps a pending idempotency key by account hash until Codex returns a recognized outcome. An ambiguous failure requires a fresh reading and another explicit request.

The offline comparison uses the compiled host, a disposable provider peer and the TypeScript phone snapshot. It covers the paid and monthly window shapes, expired readings, caching, failed probes, account changes and two attempts with one idempotency key after a lost reply. No real credit was used. Other providers, shared account sources and localized last-read notices remain separate work.

### Sidebar token history

The native host previously had no sidebar usage route. Rune can now request `GET /api/usage/sidebar` with full control access. The first authorized request queues a background scan of the configured Codex sessions directory. Rune receives a refreshing state while the scan runs. The finished report lasts 60 seconds. Missing history stays unreadable and cache initialization failure leaves the rest of the host available.

The separate `tot-dev.usage.sqlite` cache keeps model names, token counts, timestamps and hashed file and session identities. It reuses files with unchanged sizes and modification times, rescans changed files and drops removed files. The scanner skips symlinks. Lines over 4 MiB are skipped and mark the reading partial. The scanner handles consecutive usage repeats, copied rollouts and the initial burst of inherited events in a forked session.

In the isolated comparison, four complete reports matched the TypeScript sidebar calculation. The long history fixture had 103 tokens across two sessions, including a day outside the visible 147 days. The comparison checked all three ranges, calendar gaps, streaks, model totals, cache reuse and file replacement. Separate checks covered paired access, oversized lines and a blocked cache path. This measures Codex transcript usage only. Other providers and pricing require separate coverage.

### Per-run Codex token accounting

Blood previously ignored `thread/tokenUsage/updated` notifications and recorded no `run-usage:*` receipts in the host store. `codex_usage.blood` now mirrors `CodexTurnTokenUsage.ts` for local Orchestrator V2 Codex turns across main chat, project chat and delegated project workers. It tracks per-thread baselines so late updates from prior turns move the baseline without billing the active turn, deduplicates repeated frames, preserves prior steps across compaction resets, clamps cached input, optional cache-write and reasoning counts, ignores foreign thread notifications, and marks `hasSubagents` on `subAgentActivity` and completed `spawnAgent` tool calls.

Terminal `provider-turn.updated` events now persist `turnTokenUsage` on normal completion (`complete` or `unavailable`), interruption or failure (`partial` or `unavailable`), mid-turn transport disconnects (`partial` or `unavailable`), and restart recovery of claimed running turns (`unavailable`), and replay restores them intact. Local terminal Codex turns belonging to the host's verified `tot_environment` (`tot_chat_origin`, `tot_project_chat`, `tot_delegations`, excluding external `historyOrigin` and subagent provider threads) sync idempotently into `tot-dev.sqlite` under the exact SHA-256 `run-usage:` key and JSON schema used by `src/run-usage.ts`, keeping first-sighting `recordedAt` timestamps and leaving external and legacy `run-usage:*` entries untouched.

Reproduce the unit and compiled-host comparison from `backend/blood` with an offline peer and disposable stores:

```sh
blood test --release codex_usage_tests.blood codex_tests.blood
tmp=$(mktemp -d)
blood build --release -o "$tmp/tot"
node compare-run-usage.mjs "$tmp/tot"
rm -rf "$tmp"
```

The compiled-host comparison exercised seven local turns across main chat, a delegated worker and project chat (multi-step summed completion with prior-turn baseline exclusion and duplicate suppression, compaction reset with cache-write tokens and `hasSubagents`, real `/api/chat/interrupt` partial usage, mid-turn disconnect partial usage, missing-telemetry unavailable usage, and mid-turn host-crash recovery plus recovery of a deleted host receipt across restart). All `turnTokenUsage` payloads, `run-usage:<sha256>` keys and records, `usageSummary` totals (`tot` vs `workers`, including undated legacy turns), and `taskRunReceipt` usage views matched TypeScript while preserving external threads and external `run-usage:*` receipts.

Remaining gaps: the main-chat `tot_usage` / coordinator usage query tool, non-Codex providers, remote/external environment turn ingestion, and live provider verification remain open.

### Live Codex context-window usage

Blood previously rejected `view=context` on `/api/messages` and `/api/agent` and did not record live `tokenUsage` snapshots on running provider turns. `codex_usage.blood` and `codex_stream.blood` now persist `codexProviderTurnTokenUsage` (`usedTokens`, `maxTokens`, `inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningOutputTokens`, `updatedAt`) from each `thread/tokenUsage/updated` notification matching the exact active local turn (`last` call window, never cumulative totals) while preserving per-run `turnTokenUsage` accumulation and `run-usage:*` host receipts. Stale updates for prior turns still advance the per-run baseline without overwriting the active turn's live context reading, and foreign thread notifications are ignored. `project_turn` preserves existing `tokenUsage` when a terminal `provider-turn.updated` event omits it, including across `replay_thread`.

`context_usage.blood` mirrors `src/chat/context-usage.ts`, `src/chat/context-details.ts`, and `src/chat/codex-context.ts` for Rune's `GET /api/messages?view=context[&meter=1]` and `GET /api/agent?view=context&threadId=...[&environmentId=...][&meter=1]` endpoints:

- Read-only SQLite transactions serve `meter=1` from `provider_threads` and `provider_turns` alone without hydrating messages, turn items, or filesystem logs. Unavailable limits (`modelContextWindow` null, omitted, or invalid) return `limit: null` without carrying over an earlier turn's window, matching Rune's `context_meter` and `Report` contracts.
- Full reports compute the compaction-bounded transcript estimate and, for local native Codex threads with a strong UUIDv7 reference and configured `CODEX_HOME`, replay the matching rollout log outside DB locks (`O_NOFOLLOW`, `lstat`/`stat_fd` pinning, 64 MiB backwards `compacted` window search, `session_meta.id` and `turn_id` verification, ±5 s timestamp and exact token match, and fixed-label allowlist with zero raw content leakage). Before responding, the host re-verifies device authorization and exact conversation ownership (returning `409` on main session switches, `403` on unavailable/foreign agent conversations, and `401` on revoked credentials).

Reproduce the unit tests and compiled-host comparison from `backend/blood` with an offline peer and disposable stores:

```sh
blood test --release context_usage_tests.blood codex_usage_tests.blood codex_tests.blood
tmp=$(mktemp -d)
blood build --release -o "$tmp/tot"
node compare-context-usage.mjs "$tmp/tot"
node compare-run-usage.mjs "$tmp/tot"
rm -rf "$tmp"
```

The disposable compiled-host comparison verified fresh pre-selection `404`, live mid-turn meter and full report updates while a turn remained `running` (`12000/200000`), rejection of stale `turnId` and foreign `threadId` frames, post-compaction live drop (`4500/200000`) alongside exact summed per-run `turnTokenUsage` (`13800/5200/2700/450`) and `usageSummary` totals, unavailable `modelContextWindow: null` and omitted limits (`limit: null`), exact `deepEqual` parity with TypeScript `contextReport` on a native Codex rollout (including `Tool catalog`, `Skills`, `Shell`, `System`, `Messages`, `Thinking`, `Unattributed` with zero secret leakage) and clean symlink refusal fallback to `contextUsage`, conversation switching across main chat, project chat (`tot-project-bot:*`), delegated workers, `activeProviderThreadId` swaps, and unowned external sessions (`409`), paired read-only access and revocation (`401`), foreign environment and private-root denials (`403`), untouched external threads and `run-usage:*` receipts, and persistence across host restart.

Remaining gaps: live SSE push triggers for context updates, non-Codex providers, custom persona roots on `/api/agent?view=context`, remote/external environment context reads, and live provider verification remain open.

### Provider management

Blood previously had none of Rune's seven `/api/providers*` routes and hardcoded a single `"codex"` instance reading only `TOT_BLOOD_CODEX`. `providers.blood` now implements native durable provider inventory, checks, configuration, creation, removal and honest update refusal integrated with local Codex selection and execution:

- **Routes and authorization**: `GET /api/providers` (`read`), `POST /api/providers/check`, `/api/providers/update-checks`, `/api/providers/settings`, `/api/providers/create`, `/api/providers/remove` (`settings:write`, with full host-control required for `create`, `remove`, and `binaryPath`/`homePath`/`launchArgs` changes on `settings`), and `POST /api/providers/update` (`t3:connect`). Responses carry `X-Tot-Instance` and `Cache-Control: private, no-store`, and recheck device validity after any out-of-lock probe.
- **Durable registry, probing and redaction**: Built-in `codex` and user-created `codex` instances (including hyphenated slugs such as `codex-work`) persist under `provider-registry`, `provider-snapshots`, `provider-update-check`, and `provider-executable-policy:<id>` in `tot-dev.sqlite`. Probes run outside SQLite write locks, parse `initialize.userAgent` versions, classify `account/read` auth status/type and plan labels without ever storing or returning emails, account IDs, tokens or raw stderr, and keep `authLabel: null` whenever `auth != "authenticated"`. Preserved `customModels`, `environment` entries and unknown-driver records survive edits intact; HTTP views expose only `customModels` counts and `environment` variable names, and report unsupported drivers honestly as unavailable (`installed: false`, `status: "error"`, `canUpdate: false`) while advertising `drivers: ["codex"]`.
- **Selection, execution and active-run integration**: `sync_chat_catalog` updates `chat-catalog` for the host's local `tot_environment` (never clobbering imported external environments) so `/api/state`, `/api/chat/catalog`, `/api/chat/selection`, `/api/preferences`, `/api/project-chat/model`, `/api/usage/limits`, worker selection and `execute_codex` honor `displayName`, `enabled`, `binaryPath`, `homePath` (`CODEX_HOME`), tokenized `launchArgs` (without invoking a shell), and non-redacted instance environment entries. Active-run and `inUse` checks inspect both host session settings and execution projections (`runs`, `tot_codex_starts`, `tot_local_captures`, `tot_pending_inputs`, `effect_outbox`) to return `409` on disabling, removing, updating or changing paths of an active/in-use provider, and refuse built-in removal (`409`). Cross-instance switching on an existing active main conversation returns `409` (requires a new session/handoff). `POST /api/providers/update` validates scope, target, busy state and install state and refuses honestly with `409` because Blood has no built-in package updater or remote advisory feed.

Reproduce the unit tests and compiled-host fixture from `backend/blood` with offline fixture executables and disposable stores:

```sh
blood check
blood test --release providers_tests.blood worker_selection_tests.blood chat_access_tests.blood runtime_mode_tests.blood worker_idle_tests.blood
tmp=$(mktemp -d)
blood build --release -o "$tmp/tot"
python3 providers_fixture.py "$tmp/tot"
node compare.mjs "$tmp/tot"
node compare-limits.mjs "$tmp/tot"
python3 project_manage_fixture.py "$tmp/tot"
node compare-context-usage.mjs "$tmp/tot"
rm -rf "$tmp"
```

The disposable compiled-host fixture verified initial probing and version/auth extraction (`codex-cli/0.114.0`, ChatGPT Plus plan label, zero email or `accountId` leakage), the full scope matrix (`read`, partial `settings:write`, full control, revoked `401`, wrong `X-Tot-Instance` `401`), `update-checks` toggling and automatic/30-second manual check throttling, slug/driver/duplicate validation on `create`, hyphenated `codex-work` creation and custom `binaryPath`/`homePath`/`launchArgs` delivery (`CODEX_HOME` and exact tokenized `argv`), `customModels`/`environment` preservation with secret redaction, preserved unknown-driver `claudeAgent` honesty, `/api/state` and `/api/preferences` integration, real held main-chat execution on `codex-work` with mid-turn `409` active-run protections, honest `409` update and cross-instance switch refusals, missing/signed-out executable probing, removal and host-restart persistence.

Remaining gaps: remaining non-Codex/non-Claude/non-OpenCode native drivers (`cursor`, `grok`, `pi`, `antigravity`), remote provider version advisories and native package-manager updates (`/api/providers/update`), `/api/providers/antigravity` setup, `/api/provider-plugins*`, automatic implicit-default launcher bootstrap migration, cross-provider conversation handoff, and live provider verification remain open.

### Native Claude Agent provider

Blood previously treated `claudeAgent` as an unsupported driver (`installed: false`, `status: "error"`, absent from `drivers`, rejected on `/api/providers/create`, `/api/chat/selection`, `/api/preferences`, worker selection and execution). `claude_provider.blood` and `claude_transport.blood` now integrate native Claude Code CLI support alongside Codex in Orchestrator V2 without any Node or SDK fallback:

- **Registration, probing and isolation**: Built-in `claudeAgent` (`TOT_BLOOD_CLAUDE` fallback or configured `binaryPath`) and custom `claudeAgent` instances (such as `claude-work`) appear in `/api/providers` (`drivers: ["claudeAgent", "codex"]`). Probes run outside SQLite write locks using `--version` and `stream-json` `initialize` (`--no-session-persistence`, `disableAllHooks`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`) with zero user prompts. Auth status (`authenticated` vs `unauthenticated`), auth type and plan labels (`Claude Max 20x Subscription`, `Claude API Key`, `Amazon Bedrock`) are derived without storing or returning email addresses, `accountId`, tokens or raw stderr. Custom `homePath` sets `CLAUDE_CONFIG_DIR` without altering `HOME`, and security-sensitive `launchArgs` flags (`--dangerously-skip-permissions`, `--permission-mode`, `--tools`, `--allowedTools`, `--mcp-config`, `--session-id`, `--resume`, `--model`, `--effort`, stream-format flags) are stripped before spawn.
- **Catalog, selection and option compilation**: Bundled Claude models are filtered by CLI semver `minVersion` (e.g., CLI `2.1.111` includes `claude-opus-4-7` and excludes `2.1.280+` `claude-opus-5-5`). Multi-option selections (`effort` including `ultracode` → `xhigh` + `settings.ultracode` and `ultrathink` prompt injection, `contextWindow` `[1m]` model suffix and token limit, `fastMode`, `thinking`) round-trip with exact JSON boolean/string types across `/api/state`, `/api/chat/selection`, `/api/preferences`, `/api/project-chat/model` and worker selection. WAV audio attachments are refused (`409`, `supportsAudioInput: false`), while PNG/JPEG/WebP/GIF images are sent as base64 image blocks ahead of text.
- **V2 execution, approvals, tools, continuity and cancellation**: Main chat, project chat (`tot-project-bot:*`) and delegated project workers run over Claude's `stream-json` stdio protocol with `--session-id` on first turn and `--resume` on subsequent turns. Active steering stays disabled (`supportsActiveSteering: false`) so follow-ups queue cleanly. Permission modes map to `default`, `acceptEdits`, `auto`, `bypassPermissions` (with `--allow-dangerously-skip-permissions` only for `full-access`), and `plan`. Live `can_use_tool` requests route through `/api/coordinator/status` + `/api/coordinator/answer` (main chat), `/api/worker-permission/answer` (project leads and isolated editable worktree workers, re-checking worktree ownership, edit grants and symlink/traversal/`.git` safety at approval delivery), and `/api/pending-input` + `/api/pending-input/answer` (`AskUserQuestion`). SDK MCP `mcp_message` requests on server `"tot"` bridge `tot_projects`, `worker_t3_thread_launch`, project lead tools and worker terminal tools directly to Blood's V2 tool dispatcher. Assistant `usage` and terminal `result.usage` populate live `tokenUsage` (`/api/messages?view=context&meter=1`, `/api/agent?view=context&meter=1`) and idempotent `run-usage:<sha256>` receipts (`turnTokenUsage` with `complete`/`partial`/`unavailable`, `cacheCreationTokens`, `reasoningTokens`, `hasSubagents`). Mid-turn `/api/chat/interrupt` sends a `control_request` `interrupt` and settles cleanly as `interrupted` even when the CLI exits on EOF without a `result` frame. Codex execution, `/api/usage/limits` (Codex-only), cross-provider switch refusal (`409`) and external environment/thread/run identities stay preserved.

Reproduce the unit tests and compiled-host verification from `backend/blood` using disposable stores and offline fixture peers:

```sh
blood check
blood test --release claude_tests.blood providers_tests.blood worker_selection_tests.blood worker_permissions_tests.blood codex_usage_tests.blood context_usage_tests.blood codex_tests.blood runtime_mode_tests.blood worker_idle_tests.blood
tmp=$(mktemp -d)
blood build --release -o "$tmp/tot"
python3 claude_fixture.py "$tmp/tot"
python3 providers_fixture.py "$tmp/tot"
node compare-context-usage.mjs "$tmp/tot"
node compare-run-usage.mjs "$tmp/tot"
rm -rf "$tmp"
```

The focused checks passed 25/25 Blood unit tests (including version/auth parsing, manifest gating, option compilation, `CLAUDE_CONFIG_DIR` and launch-flag sanitization, live/terminal token normalization, worker selection, offline zero-prompt probing, worker path/symlink guards, and Codex/permission/context regressions). The disposable compiled-host `claude_fixture.py` run verified built-in + custom `claude-work` probing without prompts or secret leakage, multi-option `claude-opus-4-6[1m]` selection, PNG upload + WAV `409` refusal, live context meter (`2180/1000000`) and `run-usage:*` receipt (`2000` input / `180` output / `45` reasoning), `--resume` continuity and queued follow-up ordering, main-chat `can_use_tool` permission and `AskUserQuestion` delivery, `full-access` mode switching, mid-turn `/api/chat/interrupt` clean-EOF settlement, SDK MCP delegation of a Claude worker into an isolated Git worktree with `/api/worker-permission/answer` approval delivery and isolated file creation, Claude project chat, concurrent Codex project chat alongside Claude, Codex-only `/api/usage/limits`, `409` cross-provider switch refusal, and post-restart durability with zero duplicate turns and preserved `--resume` session continuity. `providers_fixture.py`, `compare-context-usage.mjs` and `compare-run-usage.mjs` also passed against the same disposable binary.

Remaining gaps: Claude native transcript breakdown beyond live `tokenUsage` on `/api/messages?view=context` and `/api/agent?view=context`, Claude usage limits and sidebar history scanning, Claude subagent inner-frame activity projection, cross-provider conversation handoff, remaining native drivers (`cursor`, `grok`, `pi`, `antigravity`), `/api/providers/update`, and verification against a live Claude Code CLI remain open.

### Native OpenCode provider

Blood previously treated `opencode` as an unsupported driver (`installed: false`, `status: "error"`, omitted from `drivers`, rejected on `/api/providers/create`, `/api/chat/selection`, `/api/preferences`, `/api/project-chat/model`, worker selection and V2 execution). `opencode_provider.blood` and `opencode_transport.blood` now implement native OpenCode 1.x and 2.x support directly in Blood over `std.sys.Net` HTTP/1.1 + SSE without any Node or SDK fallback:

- **Registration, probing and server configuration**: Built-in `opencode` (`TOT_BLOOD_OPENCODE` fallback or configured `binaryPath` / `serverUrl`) and custom `opencode` instances (such as `opencode-v2`) appear in `/api/providers` (`drivers: ["claudeAgent", "codex", "opencode"]`). `POST /api/providers/settings` accepts host-control-gated `serverUrl` and `serverPassword` alongside `binaryPath`, `homePath` (`XDG_CONFIG_HOME`/`XDG_DATA_HOME`), and sanitized `launchArgs`; `serverPassword` is persisted privately in `provider-registry` and redacted from every HTTP response. Probes run outside SQLite write locks for both external HTTP servers (`GET /api/info` for 2.x, `GET /global/health` for 1.x, UTF-8 HTTP Basic Auth `opencode:<password>`, rejecting `https://` and embedded credentials rather than relying on pre-alpha TLS) and local binaries (`--version`, enforcing `>= 1.14.19`, spawning `opencode serve --hostname=127.0.0.1 --port=<ephemeral>` with coordinator config isolation). Version classification cleanly distinguishes OpenCode 1.x (`< 2.0.0`) and 2.x (`>= 2.0.0`) and refuses outdated binaries (`< 1.14.19`).
- **Model catalog, options and attachments**: OpenCode 1.x (`GET /provider` + `GET /agent`) and OpenCode 2.x (`GET /api/model` with readiness polling + `GET /api/provider`) flatten models to canonical `providerID/modelID` slugs with `subProvider`, `contextWindowTokens`, `supportsAudioInput: false`, and `variant`/`agent` option descriptors across `/api/state`, `/api/chat/catalog`, `/api/chat/selection`, `/api/preferences`, `/api/project-chat/model` and worker selection. WAV audio attachments return `409`, while PNG/JPEG/WebP/GIF images and files are passed as `file://` parts (1.x) or local attachment paths (2.x).
- **V2 execution, loopback HTTP MCP, live decisions, usage, continuity and cancellation**: Main chat (`tot-chat:*`), project chat (`tot-project-bot:*`) and delegated project workers execute against both OpenCode 1.x (`/session`, `/prompt_async`, `/event`, `/permission/{id}/reply`, `/question/{id}/reply`, `/abort`) and OpenCode 2.x (`/api/session`, `/prompt`, `/api/event`, `/permission/{id}/reply`, `/form/{id}/reply`, `/interrupt`). Active steering stays honestly disabled (`supportsActiveSteering: false`) so follow-ups queue cleanly. Local servers receive an ephemeral loopback HTTP MCP server (`127.0.0.1:0`, per-turn random bearer token, polled non-blockingly during both `mcp.add` and SSE streaming to prevent deadlocks) bridging `tot_projects`, `worker_t3_thread_launch`, project lead tools and read-only worker terminal tools into Blood's V2 tool dispatcher. Permission rules map access modes (`approval-required`, `auto-accept-edits`, `auto`, `full-access`, `plan`, read-only worker, project lead `*` deny + MCP allow). Live `permission.asked`, `question.asked` (1.x) and `form.created` (2.x) route through `/api/coordinator/status`, `/api/coordinator/answer`, `/api/worker-permission/answer` (re-checking worktree ownership, edit grants and traversal/symlink safety at delivery, automatically rejecting out-of-scope edits) and `/api/pending-input*`. Step token frames (`step-finish` / `session.step.ended`) populate live `tokenUsage` (`/api/messages?view=context&meter=1`, `/api/agent?view=context&meter=1`) and terminal `turnTokenUsage` + idempotent `run-usage:<sha256>` host receipts. Follow-ups verify and reuse the native OpenCode session (`GET /session/{id}` + `PATCH` / 2.x `agent`+`model` switch), `/api/chat/interrupt` aborts active turns cleanly, and Codex, Claude Agent, `/api/usage/limits` (Codex-only), `409` cross-provider switch refusal and external environment/thread/run identities stay preserved.

Reproduce the unit tests and compiled-host verification from `backend/blood` using disposable stores and offline fixture peers:

```sh
blood check
blood test --release opencode_tests.blood providers_tests.blood claude_tests.blood worker_selection_tests.blood worker_permissions_tests.blood codex_usage_tests.blood context_usage_tests.blood codex_tests.blood runtime_mode_tests.blood worker_idle_tests.blood
tmp=$(mktemp -d)
blood build --release -o "$tmp/tot"
python3 opencode_fixture.py "$tmp/tot"
python3 providers_fixture.py "$tmp/tot"
python3 claude_fixture.py "$tmp/tot"
node compare-context-usage.mjs "$tmp/tot"
node compare-run-usage.mjs "$tmp/tot"
rm -rf "$tmp"
```

The focused checks passed `blood check` and 30/30 Blood unit tests (version/URL/UTF-8 Basic Auth parsing, v1 & v2 model catalog flattening, environment isolation, launch-flag sanitization, permission rules, token accounting, worker selection, offline v2 HTTP probe with UTF-8 password, plus provider/Claude/Codex/permission/context regressions). The disposable compiled-host `opencode_fixture.py` run verified built-in OpenCode 1.x (`1.18.32`) local server spawning, outdated `1.14.18` refusal, custom `opencode-v2` external server probing (`2.0.18`) with UTF-8 password authentication and zero secret leakage, scope/auth matrix (`read`, partial `settings:write` `403`, wrong instance `401`, revoked `401`), multi-option `variant`/`agent` selection and `subProvider` metadata, PNG upload + WAV `409` refusal, main-chat SSE streaming with live context meter (`1970/200000`) and `run-usage:*` receipt (`1850` input / `150` output), live `permission.asked` and `question.asked` handling plus queued follow-up ordering, mid-turn `/api/chat/interrupt` abort, `409` cross-provider switch refusal, loopback HTTP MCP delegation of an editable OpenCode worker into an isolated Git worktree with automatic rejection of out-of-scope `../escape.txt` and `/api/worker-permission/answer` approval of `created.txt`, OpenCode 2.x project chat (`tot-project-bot:*`) with `form.created` question, context meter (`1010/256000`) and session continuity, Codex `/api/usage/limits` coexistence, untouched external `run-usage:*` receipts, and post-restart durability with zero duplicate turns and preserved session continuity. `providers_fixture.py`, `claude_fixture.py`, `compare-context-usage.mjs` and `compare-run-usage.mjs` also passed against the same disposable binary.

Remaining gaps: remote HTTPS OpenCode server URLs (deferred while Blood TLS remains unaudited), OpenCode Go usage limits and sidebar history scanning, active steering (`supportsActiveSteering: false`), OpenCode subagent inner-frame projection, thread rollback/fork/snapshot, cross-provider conversation handoff, remaining native drivers (`cursor`, `grok`, `pi`, `antigravity`), `/api/providers/update`, and verification against live OpenCode 1.x/2.x CLI and server binaries remain open.
