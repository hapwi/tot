# T3 chat baseline

**Historical engineering reference.** This records the original client and
server integration. Its version pins, paths, fixtures and setup commands
belong to that implementation. For current operation and tests use
[the Blood host guide](blood-rune.md).

## Keeping follow-ups warm

At `317b7f897cd506694b2732e529b2ca8bf1cdfcd2`, the reference server manages idle and viewed sessions in `apps/server/src/orchestration-v2/ProviderSessionManager.ts`. Its `Adapters/CodexAdapter.ts` supplies permission settings for each turn. Tot applies those principles to a conversation that spans Main, a project lead and an ordinary project thread. A temporary review restriction previously changed the lead's process key on every transition between work and review, even when the native thread ID stayed the same.

The Blood host now distinguishes configured access from per-turn limits and extends viewing interest to already loaded threads owned by the viewed conversation. Compare process starts and resumes separately from token usage. A direct reference edit needs one conversation. Tot also pays for routing the request, reviewing the result and reporting back.

At `52ebb9a46d91ea60ca379d6bdd573dd11013273b`, `apps/server/src/orchestration-v2/NotificationMailbox.ts` announces completion by task ID. The orchestrator in `apps/server/src/mcp/OrchestratorMcpService.ts` resolves the result for the caller. Tot keeps full delivery records for chat and recovery. Main receives the request, project, thread, review outcome and report. The lead receives inspected evidence with short references scoped to the review. This keeps ordinary follow-ups in the same thread without requiring another read just to verify a result.

The Codex adapter in that revision keeps per-file Git headers so a patch parser can distinguish files and moves. Tot preserves those patches and the original review excerpts. In a lead notification it can omit an exact same-file header when the adjacent file name already identifies that hunk.

## Tot-owned synchronization, controls and media

The Tot client adapts the reference lifecycle in `packages/client-runtime/src/connection/supervisor.ts` and `state/threads.ts`: bounded snapshot loading, cursor replay, completion markers, separate synchronization and socket liveness deadlines, and jittered read-only recovery. `web/src/lib/chat/sync.ts` owns the lifecycle used by conversation and project-thread stores. Loaded conversation data and authenticated RPC readiness are separate from timeline catch-up: fresh messages can dispatch with native auto intent while replay continues. Initial history, transport loss and uncertain receipts retain their guards. A stalled subscription resubscribes without closing a healthy socket; uncertain mutations retain their original receipts and are never automatically replayed. This is a Tot adapter of those rules, not a wholesale import of the reference application's Effect runtime, environment registry or relay routing.

The combined model/effort popup follows `ProviderModelPicker.tsx` and `ComposerControlsBar.tsx`; native reply images use the backend's signed `media-file` asset resource, as in `ChatMarkdownMedia.tsx`. These comparisons use the read-only reference at `ad9e87111fd9b2f10ec320b4de0a6ad3a092278a`. Tot's own provider catalog, authenticated host and thread identities remain authoritative. The separate T3 application is not required for these paths.

## Historical embedded client

The original embedded client ran a separate T3 instance with Tot's project-lead
harness and companion shell. It connected to the user's regular T3 Code app
through MCP. Each instance kept its own thread IDs and server authorization.
The [client migration plan](tot-client-migration.md) documents that transition.

Tot now builds its own runtime from `backend/blood/`. The October 18, 2026
baseline came from [T3 Code at revision `16918b57d6`](https://github.com/pingdotgg/t3code/tree/16918b57d6754d6f145e9b6367c825aa31a740da).
The retired archive had SHA-256
`51c2540e488574cc7f8f0f69ac0e49cd443fe55a72d8ad018f4ea228f89f5f56`.
The host package includes the [T3 MIT notice](../vendor/t3/LICENSE) for adapted code.
Runtime artifact field names remain compatible with installed readers.
The former patch digest now identifies the backend source tree.
The local `t3-tot-checker` checkout is a read-only reference, never a build input.

## Source trace

| Behavior | Upstream source | Tot boundary |
| --- | --- | --- |
| Composer, optimistic echo, sending, queue/steering, attachments and errors | `apps/web/src/components/ChatView.tsx` and `components/chat/ChatComposer.tsx` | Run the actual client. Browser commands and uploads pass unchanged to Tot's isolated native backend. The harness observes accepted native inputs without dispatching another copy. |
| Streaming, chronological rows, working time and scrolling | `MessagesTimeline.tsx`, native thread projection and timeline anchoring | Run the matching native subscription, projection, Markdown and list components; no Tot typewriter or work-group transcript projection in this path. |
| Provider models and options | Native provider picker and `thread.model-selection.set` | Keep the exact selected instance/model/options. Observe native changes for durable Tot state. Existing supported provider-settings synchronization remains; redacted remote secrets cannot be copied. |
| Provider tools and policy | Native Codex/Claude/ACP adapters and shared runtime instructions | Preserve native tools and the selected runtime policy. Append bounded Tot identity to native context. The project-lead instructions direct project implementation to regular T3 workers. |
| Regular T3 project and thread operations | Connected instance's actual `tools/list` and `tools/call` | Forward advertised schemas and calls; inherit exact caller model/options on external launches lacking a bound caller. Preserve source/run checks, acceptance uncertainty, original assignment ownership and worker grant ceilings. Tools requiring an agent bound inside regular T3 still require that native context. |
| Memory, goals and outcome evidence | Existing Tot harness | Durable state remains separate from T3-owned execution state. Native turn completion does not establish project delivery. |
| PR/shipment cards | Tot `PullRequestCard` and `ReleaseCard` | Add cards after their native assistant message. Use actual T3 PR references and existing verified shipment receipts. `tot_show_results` can display recorded cards again. |
| Companion and theme | Existing Tot shell/preferences | Keep the centered Tot and localized blur. Share Tot's existing color tokens with the client so chat, composer, sidebar and work area use one palette. |
| Workbench references | Native composer's draft store and editor handle | Insert requested file/goal references into the actual native draft. Preserve attachments; never submit through the bridge. |
| Browser authorization | Native CLI pairing and `/api/auth/browser-session` | Exchange a one-use standard browser grant. Keep native cookies HttpOnly and bind transport access to the authorized Tot device, environment and expiry; revoke its sockets when device access ends. |

## Evidence and remaining boundaries

The saved failed project launch was rejected before intake because it omitted
`modelSelection` and the project had no default. The previous retry guard treated
that known rejection as uncertain. The exact pre-intake error is now classified
as nonacceptance; external native launches inherit the existing selected model
and options without silently changing them.

A passive replay of one existing reply contained four public message updates
of 62, 140, 238 and 238 characters over about 0.87 seconds. That establishes that
the backend emitted incremental text; it does not measure model startup or prove
a before/after generation speedup. No test message was sent into the user's
conversation. The old client grouped messages by work ID, which could place a
final answer above a later steering message. The native timeline owns ordering.

The embedded native client requires the authorized Tot service's same-origin
address. Older installations without an activated native package, read-only
clients, and a separately hosted client pointing at a different machine origin
retain the compatible existing surface. This migration does not claim those
fallbacks are native or that every regular T3 tool works without its required
in-instance caller. Native browser/desktop integrations also retain their own
host prerequisites.

Local builds and read-only browser inspection do not establish a live provider
run or shipment. Keep release and deployment authorization separate.

## Current client/harness refinements

The backend's `src/provider/instructions.ts` was already the authoritative Tot identity source. `src/chat/session-instructions.ts` now generates the provider compatibility files and native instruction payload from it, using atomic file replacement. Codex receives developer/application context, Claude appends the shared runtime context, and Cursor/Grok use the common ACP runtime-instruction channel. Provider policy and project-worker instruction files stay native. The compatibility files are generated artifacts, not independent prompts. User guidance remains durable, with refreshes at idle boundaries.

Steering, originating-window association, exact worker ownership, stop/permission gates, acceptance receipts and result verification are code paths, not formatting instructions. A concise developer-brief compiler links accepted feedback IDs before the native project tool dispatch. Formatting rules guide generation and retain native code-block copy controls and verified result cards; no response rewriting pass is applied.

The top-right project change inventory reads authorized local project checkouts and omits zero/zero line totals. It does not aggregate every registered worktree or remote checkout. Worker Files, Changes and Changelog retain their workspace selector. Terminal availability still depends on the selected runtime/workspace; the neutral Tot coordinator terminal is not presented as a regular project worker terminal.

Native visualization verification uses `node scripts/verify-native-visual.ts` after building the pinned backend. It invokes the real native `html_preview` and `html_render` registrations against an isolated caller/test store, verifies the Codex/Claude reference parser, and saves the prepared HTML and reference in a temporary directory. It never adds a message to the live Tot thread. The published sample was also mounted in T3's actual `HtmlRenderDocument`, clicked on desktop and at 390 px, and reloaded successfully with its sandbox intact. This is a controlled producer/renderer check, not a live model-provider generation test. Formatting acceptance cases are checked against the backend policy; provider compliance with every wording remains a live-use check.

## App-managed Hapstack runtime delivery

### Conversation context and worker follow-ups

Tot's application policy is stable across task progress, ownership and ordering updates.
Those records remain durable and are available through `tot_context kind=recovery`
after context loss; they are not appended to the policy or replayed every turn.
Native provider compaction remains provider-owned and is not made more aggressive.

New project assignments return a scoped `briefId` from `tot_prepare_brief`. The
worker gateway resolves that reference and validates its original source, run,
project, contract and stop gates before dispatch. The model does not echo the
compiled brief or its internal contract. A related genuine user follow-up can
call `worker_t3_thread_send` with the existing accepted `threadId`, a short changed
instruction and `mode:auto`. Native T3 steers a running thread or continues the
same idle thread. No new task, provider session, conversation import or full brief
is needed. Changes to paused scope and unregistered workers retain their explicit
contract and lifecycle controls. A previous read-only check exemption never
automatically exempts a later edit.

Worker messages carry the requirements once; structured contracts stay on the
dispatch receipt. Workflow and handoff policy initialize once per accepted worker
configuration. Follow-ups retain the native project context and receive changed
instructions plus a renewed reporting capability when necessary. Research children
continue to use T3's task-only delegation, without parent conversation history.

The native Codex adapter disables shell tools only for Tot's main and background
coordinator IDs; project workers and research children retain native execution.
Worker instructions resolve against `runtimePolicy.cwd`, the adapter's actual
bound workspace. Accepted-result reads validate their recorded task and current
foreground/background read scope independently from execution ownership; they do
not transfer ownership or release stops and holds.
The foreground activity caption reports model wait until actual activity arrives.
Opt-in `TOT_HARNESS_PERFORMANCE=1` timings distinguish the first provider event and
first tool from the original work timer, and never include prompts or tool payloads.

The older Engine prompt path already included the pinned bundle entry. The native client bypassed that path: its provider policy only advertised `kind=workflow`, and normal MCP worker dispatch carried no workflow pin. Installed local skills did not repair that missing delivery.

`HapstackUpdates` now publishes the bundle it actually verified as `hapstack-effective`, including fallback after integrity failure. The single backend provider policy includes that bundle's exact source/version/commit and entry, with automatic applicability guidance for engineering tasks and no workflow lookup for ordinary chat. Generated files and the shared Codex/Claude/ACP instruction channel use that same policy. Native intake records the policy's pin, and normal native worker launch/send calls carry the accepted assignment's workflow context. Brief compilation retains the user content and criteria; adding workflow context does not grant agents or authority.

Off suppresses the scoped workflow tool and workflow context on subsequent worker sends immediately. It does not cancel an already running workflow or retract instructions already delivered to a provider. Provider instruction changes and new managed versions apply at an idle boundary. In-flight task pins remain unchanged. Re-enabling uses the current verified bundle for new tasks. The automatic bundle checker still runs while Off.

The checker runs at service startup and every six hours, and Settings can request another check. It resolves the official main branch, verifies exact Git objects, manifests, references and file integrity, and atomically activates compatible updates. Offline, incompatible or corrupt candidates retain a verified prior/bundled version and expose failure. `lastSuccessfulAt` and `stale` distinguish freshness from the timestamp of a failed attempt. The live installation was observed on app-managed 0.5.0 at bf9a79eea221d967fec3850fedf77cda7722afe9; that is distinct from the code commit currently installed in its backend.

`test/hapstack-runtime.test.ts` exercises real instruction-file generation, native intake, native worker tool arguments, idempotent receipts across a toggle, deferred active-session refresh, automatic idle refresh on bundle advancement, retained task pins and offline freshness behavior in an isolated store. No live preference is toggled and no live message is sent for that check.

### Worker updates and result review

Worker transport records remain in the durable wake outbox and native server-created
notification history. They do not become Tot user messages. Before dispatch, Tot
reads the accepted run's actual state, skips bare waiting/start transitions and
coalesces duplicate terminal results by environment/thread/run/result state.
Monitoring uses its own exact assignment-bound system control; it cannot replace
user request/run provenance or launch independent work. Uncertain acceptance is
retained and reconciled from saved receipts. The main native timeline excludes
these transport rows and monitoring duration folds before virtualization, while
keeping useful assistant replies, failures, native input and real-work durations.
The main Tot minimap is omitted.

### Worker facts without a model turn

Regular T3's external API (`docs/orchestration-v2/orchestrator-mcp-server.md`) has no way to put an
assistant message in a thread without a run: `message.dispatch` starts or queues one, and a blocking
question holds the active run. Tot Chat is Tot's own fork, so patch `0015-tot-worker-facts.patch` adds
one command, `tot.fact.record`. It records a run-less assistant message that starts, steers and answers
nothing. The command is signed with HMAC-SHA256 over the thread, message ID and text hash, using the
gateway key only Tot's service and the backend hold, so a browser session cannot author one. A repeated
message ID is recorded once. The change needs a rebuilt backend; until then recording fails, the saved
report stays pending, and the model-delivered report still carries the worker's final report.

When a worker run finishes, Tot validates its final message once (exact environment, thread, run and
item, paged back through up to 200 earlier messages and up to 40,000 saved characters), saves it with its
hash on the `worker-report`, and posts a concise fact (first 1,500 characters) before anything waits on
the coordinator. That happens while the coordinator is busy or an unrelated question is pending, for
stopped-free tasks only, and for results up to three days old. Assessment, actions and shipment follow
from the coordinator turn as before and do not repeat the fact. Visible and saved truncation are stated
separately. A result parked as history (replaced session) still posts its fact and returns to normal
delivery once a new adoption gives it a live owner.

Wake failures are classified. Temporary outages retry with a 5-minute ceiling and never become a
blocker. History is parked without being retried. Only a lapsed connection or pairing stays blocked, and
it resumes when that grant changes. A coordinator that fails ten consecutive deliveries blocks with its
reason and resumes when the coordinator selection or session changes, so retries add at most ten
control rows per result.

### Task-owned waits, pull requests and budget

`tot_wake` without `threadId` and `runId` makes a wake owned by the canonical task and the verified
current Tot Chat session. It needs no worker, is saved before it is armed, fires once across restarts,
and waits, saved, while no verified session exists. Holds and stops keep it from firing, and release
lets it fire. The coordinator turn it starts is a control for that task only: its activity drives that
task's Working state, never queued goals in general.

Every task shares Tot Chat's one thread, so a pull request linked there names no task. The
`tot_task_pr` tool records an explicit association between one canonical task and a pull request
(`task-pr-links`). It also links the pull request to Tot Chat's thread through T3's supported
`thread.pull-request.link` command, and reads the thread's links through its backend projection. A
change in checks, state, review decision or conflict wakes only the tasks explicitly linked to that
pull request. A task can have several pull requests, and one pull request serves several tasks only
through one link per task. Links nobody claimed stay in `unassigned-pull-requests` and wake no one. Tot
does not call T3's `thread.pull-request.watch` for its own thread, because that wakes the thread
directly and would bypass Tot's holds and stops. A pull request observation is news and never
authorizes a merge.

A worker thread that advances to a new run keeps the run it was accepted as. The superseded record is
kept in `accepted-runs:*`, and a run Tot already captured a report for also counts. A pending report,
its control and its progress evidence therefore stay valid for the run they were accepted on, without
adopting the later run or gaining any other authority.

`tot_task_activity` with `workerThreadId` shows a task Working for as long as that accepted worker
thread is live, so one worker advancing two tasks shows both. It owns nothing and moves no worker
ownership. Tot's own work uses the coordinator turn as before. Other queued or held tasks stay idle.

A failed worker run's budget inspection is saved until the native state is actually read. A usage limit
with no reset time shows "Waiting for budget reset", probes up to five times (15, 30, 60, 120 and 240
minutes), and arms the verified reset when it appears. After the last probe it says to resume manually.
For Tot's own provider, a usage-limit failure with a verified reset arms T3's native
`thread.metadata.update` resume control (`autoResume`), unless the run was stopped or its work is on
hold. A reset that has already passed is armed too, and T3's own recovery sweep (pinned
`UsageLimitRecoveryWorker`) sends the continuation when an armed reset is due. T3 refuses a window that
had already expired when the run failed, so that one stays manual. Arming is retried five times at most.
Tot never resumes anything itself.

### Proof attachments, the worker MCP and notifications

`tot_attach_proof` (coordinator) and `tot_proof` (workers) show screenshots, video, PDFs and text or
log files in Tot Chat as normal native attachments, with no HTML wrapper or card. Both go through
`src/proof-attachments.ts`: the task must be real, the result must be an accepted run of that task
(current, retained or reported) that exists on the named worker thread, and a pull request is shown
only when that task was explicitly linked to it. Files must be inside that exact worker thread's own
worktree or its authorized project root (realpath, no symlink escape), of an allowed type, and within
T3's limits (images 10 MiB, other files 50 MiB, four per message). Tot copies the validated bytes into
its own `proof/` directory, uploads them through T3's supported upload, and records the message with
the extended, signed `tot.fact.record` command (patch 0015, which now also signs the attachments).
Provenance (task, environment, thread, run, item, sha256, source path) is kept in `proof-attachment:*`.
Images are native image attachments. T3 has no video attachment type, so video and other files are
file attachments; how the native client renders them is unverified here.

Regular T3 workers report to Tot with one transport-independent operation, `reportWorker`
(`src/worker-reporting.ts`), through Tot's private worker transport (`src/worker-transport.ts`): its own
loopback listener (`127.0.0.1`, not the browser-facing service, Tailscale or the native web proxy) with
two routes over the same gateway: `POST /mcp` (MCP tools `tot_report` and `tot_proof`) and `POST /report`
(HTTP). The listener refuses any request with an Origin header or a non-loopback Host, and every action
needs an assignment capability, so browsers have no worker control authority and no route to it exists
on the shared listener. T3 follows the same pattern for its own tools: a provider session gets a
private MCP endpoint and credential (`apps/server/src/mcp/McpSessionRegistry.ts`, injected by
`ProviderSessionManager`; `claudeMcpQueryOverrides` in `ClaudeAdapterV2.ts`, Codex `-c
mcp_servers.t3-code.*`), and its replayable events carry a sequence cursor; Tot's equivalent is the one
durable report and wake inbox below, with receipts and acknowledgment, not a second queue.
Lifecycle: `start()` binds at startup (preferred port from `TOT_WORKER_PORT`, else the last port, else a
free one), publishes the real address in the `worker-transport` setting and in
`<Tot data dir>/worker-transport.json` (mode 0600, replaced if stale), `recover()` restarts it from the
existing recovery tick, and `close()` removes the address on shutdown. Briefs offer HTTP only while it is
listening. Native T3 terminal events remain confirmation and fallback.

A report is the worker's own description. It answers no native pending request, grants no approval,
lifts no hold or stop, cannot complete the task and authorizes no SCM, shipping or other action. A
needs-input report is not a native question and cannot be answered as one. A handoff saved before the
run ends means only "handoff-ready"; native terminal status plus the saved result confirms completion,
and the single visible fact then shows the handoff beside the worker's final message. Native
completion detection is unchanged and remains the fallback if a worker never reports.

Identity. T3 issues a per-thread credential only for its own `t3-code` MCP server; a third-party MCP
server or an HTTP call gets no caller identity, and T3 injects nothing per thread into a worker's tools.
Tot therefore trusts no caller identity. Every call carries a capability that Tot mints into one
dispatched brief (`src/worker-capability.ts`): an HMAC bound to the canonical task, project,
environment and that brief's own identity, stored only as a hash. It is honored only for the worker
whose accepted native-mcp receipt contains that exact brief, on the run that acceptance created, while
that worker is live, unstopped and in the task's authorized project. A replacement worker, a later brief
to the same thread, a run T3 resumed natively, a stop, a finished task, a changed project, another
environment or an explicit revocation each end it, so an old credential cannot report or show proof as
a replacement or a newer run. A natively resumed run has no fresh capability (Tot cannot issue one
without dispatching a new brief) and falls back to native events.

Issuance and registration Tot can run with supported interfaces: issuance is automatic, because
`tot_prepare_brief` mints the capability into each brief when reporting is reachable, and HTTP needs
no registration (the brief carries the live `reportUrl`). MCP is offered after a worker host reaches the
transport once (`worker-gateway-seen`): add an MCP server named `tot` with the `mcpUrl` from
`worker-transport.json` to the worker provider's own MCP configuration (for example Codex's
`config.toml` or Claude's MCP settings), then call `tools/list` once from a worker. This is the exact
boundary: T3 itself injects only its own `t3-code` MCP server per provider session
(`claudeMcpQueryOverrides`, `ProviderSessionManager`), so it offers no way to add a third-party server
or per-thread identity to a worker. The provider's own configuration is static, which is why every call
carries the brief-scoped capability. Tot does not change T3 or provider configuration.

Push gains three actionable events beside completed, failed and question: `budget-wait`,
`needs-human` (a needed check, or delivery blocked on the user) and `pr-ready` (open, not draft, all
checks passed, no requested changes or conflict; it states that nothing is merged). They share the
existing dedupe tables and per-device opt-in. Events present when a device subscribes are a baseline,
and a kind can be muted with `push-muted-kinds`. A device whose open app reported focus in the last 45
seconds (`POST /api/push/focus`, sent by `use-push-focus.ts`) gets no notification for that event.

Actual native pending questions appear above the native composer. Tot can answer
routine questions from existing context through the same validated request/schema
and response path as a direct user answer. Permission requests keep their separate
gates. A lost answer acknowledgement cannot trigger an automatic second response.

`tot_show_preview` connects an inspected worker result to the existing Tot Files
surface, rendering Markdown with bounded relative image reads. It pins the worker
thread, environment, project and verified workspace identity; unavailable or
changed worktrees cannot fall back to the project root. The compact entry persists
with its Tot reply. Regular-T3 attachment IDs are never treated as Tot-native IDs.
PR/shipment cards, Changes, Changelog and native HTML visuals remain independent.

Verified shipment receipts are separate from settlement receipts. After a complete
accepted result and GitHub/default-branch/version verification, settlement also
requires a completed assignment, no unfinished goal parts or queued work, the
same latest terminal worker run, no pending native request and an empty native
queue. Tot uses `t3_thread_organize` and confirms the acknowledged settled thread.
Native T3 atomically guards active runs, blocking requests and queued user messages.
Failed or uncertain settlement retains the shipped receipt and does no cleanup.

## Blood conversation context

The reference at `78c70108a1e4057b0c0e4e988374b2c1683585ff` separates task-only
delegation (`apps/server/src/mcp/toolkits/orchestrator/tools.ts`), capability
instructions (`apps/server/src/provider/CodexDeveloperInstructions.ts`) and
window budgeting (`packages/provider-core/src/server/handoffBudget.ts`).
[Tot's budget](../backend/blood/handoff_budget.blood) adapts that reservation
logic under the [upstream MIT notice](../vendor/t3/LICENSE). It uses the active
native turn, model limits when available, current input and attachments. Tot
keeps a 16,000-byte ceiling on transferred history.

Only Main and project leads refresh automatically on an idle human turn. The
default threshold is 80% of the usable window, or sooner if the request and
reserve would exhaust it. A refresh considers the last six conversational
turns. It preserves the visible thread, delivery records and lookup access.
Managed threads keep their own provider lifecycle. The host still enforces
permissions, routing and ownership regardless of what the model says.

Run `scripts/tot test bot_context_tests.blood --timeout 180 --show-output`
to exercise this behavior with a temporary host and offline provider.
[The tests](../backend/blood/bot_context_tests.blood) inspect the outgoing
provider requests, session IDs, retrieval results, visible messages and
estimated usage categories. They do not measure the quality of a live model.

### Tool discovery and input accounting

At [`0d1731a44c14`](https://github.com/pingdotgg/t3code/tree/0d1731a44c1425b37e196fbb6e8b95de4f920853),
T3 Code's `apps/server/src/mcp/McpToolExposure.ts` keeps a small set of tools
visible to clients that support discovery. Its `McpHttpServer.test.ts` checks
discovery, `provider/CodexDeveloperInstructions.ts` scopes tool instructions
to available capabilities, and `provider/AgentContextBudget.test.ts` guards
the size of advertised schemas.

Tot uses Codex's native deferred namespace for optional tools. Main starts
with project lookup, handoff and recall. Leads start with thread creation,
control, review, wait and project context. A managed thread can submit its
output directly. The host still builds the full authorized catalog before
grouping it. Connected apps keep their own namespace and grants. A changed
catalog takes effect at the next eligible session refresh.

The offline host tests bound the bytes of direct schemas and developer
instructions independently. Wire size includes deferred schemas and does
not measure model input. For live comparisons, use the same model, access
mode, connected tools and prompt in fresh disposable workspaces. Compare
the first call's reported input and cached input separately. Record tool
calls and later skills updates before comparing follow-ups. The context
view estimates proportions from the matched provider rollout. It counts
only visible definitions, including recognizable Tot sections inside Code
Mode, and never sends instruction text to a client in the breakdown.
