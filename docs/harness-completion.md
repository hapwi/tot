# Remaining harness work

Base: cfb8770dee7f5be9bda4b4629d55561e70d0a937. Changes stay local under the current source/check handoff instruction. No release, installation, new runtime, package upgrade, browser feature or development subagent.

## Data and ownership

- Retry state adds a first-failure time, bounded attempts and an explicit exhausted state to existing saved wakes, budget inspections and visible-result delivery. Saved results are retained. Existing Reconcile saved work can reset exhausted attempts; it grants no task, stop or approval authority.
- A run receipt is a bounded, allowlisted read-only projection of existing task, dispatch, owner, handoff, retry and delivery records. It contains IDs, states, counts and evidence references; no prompts, transcript, command output or credentials. Unknown token/cost/rollback data stays unknown.
- A compact root policy retains authority and request ownership. Optional guides load through existing context retrieval. A bounded active-task recovery capsule is supplied by the harness, not reconstructed by a new model turn or mandatory turn-start tool calls.
- Check verification uses exact accepted command/tool evidence from supported T3 interfaces. Worker claims are distinct from verified results. It must not execute arbitrary model-supplied shell commands or silently widen T3 grants.

## Sketch and choices

`retryFailure(saved, now)` returns bounded state. `taskRunReceipt(store, taskId)` returns a projection. `taskRecoveryContext(store)` returns bounded task data. `TaskCheckVerifier.verifyTask(workId, runs)` reads trusted native evidence for exact accepted owners.

A second event store/runtime was considered and rejected: existing SQLite receipts own history. Requiring the model to fetch every policy and task on every turn was rejected: the root map and automatic recovery capsule avoid that cost. Broad shell interception is not claimed where native tools bypass Tot; enforce supported owned boundaries and retain upstream approval ceilings.

Throughput checkpoint: repeated context, failed reads and duplicate verification are the targeted costs. Tests count source reads and instruction bytes. Verification caches exact handoff, source grant and observed worker state. Failed or invalid evidence remains a blocker until those inputs change or explicit reconciliation requests another read. Stops and pending decisions retain separate checks. No per-token content telemetry or timer-driven model polling was added.

Model the Domain determines the typed retry/evidence state. Sequence work into verifiable units determines focused checks after each local unit. The pinned Hapstack how/architect steps are performed locally under the user's no-subagent rule; no independent review is claimed, and the repository's prohibition on a general review remains authoritative.

## Work units

1. Bound recovery retries and expose exhaustion without dropping events.
2. Project one compact task run receipt from existing records.
3. Reduce always-loaded policy and restore scoped task context without model bookkeeping calls.
4. Verify referenced runtime checks independently and tighten Tot-owned tool mutation boundaries.
5. Repair relevant observed harness diagnostics and run the fixed source gate; record external budget, signing, device and runtime-containment limits honestly.

## Local implementation

`src/retry-policy.ts`, `src/autonomous-coordination.ts` and `src/provider/worker-stream.ts` cap failed wakes, budget inspections, native-resume reads and visible-result delivery. Ten failures or thirty minutes parks recovery. Existing saved results remain available. Explicit host reconciliation resets exhausted attempts unless a continuation gate still holds the task. Successful subscriptions and scheduled recurrence remain ongoing by design.

`src/task-run-receipt.ts` projects existing records through `tot_context kind=work`. The receipt has a 6,000-byte limit, marks incomplete coverage and caches unchanged reads. It contains identifiers, current saved revision states, native research children, check counts, verification state, retry metadata and release references. It does not reconstruct unrecorded raw tool calls or invent a chronological history that SQLite never recorded. `src/run-usage.ts` consumes provider-turn events already on the native stream or returned by verification reads. Session totals are excluded. Main-agent, partial and shared-run coverage remain explicit. Unknown child run IDs, cost and rollback point remain null.

`src/coordinator.md` keeps root authority rules and points to `src/coordinator-details.md`. `src/provider/instructions.ts` exposes optional guides through the existing `tot_context` tool. `src/task-recovery-context.ts` adds at most 2,400 bytes of saved task data, including accepted native research-child IDs. Decisions and risks can be saved in existing progress and handoff writes. The coordinator refreshes at an idle boundary with no pending decision. Identical instruction files are not rewritten.

`src/task-checks.ts` reads the separately authorized native T3 projection. A required reported command must match the exact accepted thread, project and run, with a completed command and explicit exit code zero. A later failure overrides an earlier pass. Optional contract commands must all have passing evidence. Tot does not execute these strings. The check applies at native and HTTP progress, task reports, lifecycle, outcome and legacy queue completion. Missing pairing or evidence blocks review while preserving progress and handoff records. Readiness verification happens within the existing report call, with no extra model tool call.

`src/tool-boundaries.ts` filters advertised tools and rejects unsupported mutations before RPC. Native research follow-ups require the current request's accepted child. Project sends and launches retain their existing prepared-contract and writer-reservation checks. This cannot intercept shell commands or credentials outside Tot's gateway.

The pull-request workflow adds twelve fixed files for these paths, including the completion-presentation regression checks. It retains one Linux job, no dependency installation, five-minute timeout and cancellation of superseded runs. No packaging or release trigger was added.

## Completion visibility

Read-only inspection confirmed that direct Tot worker facts were saved as native assistant messages with `runId: null`. `web/src/components/chat/timeline.tsx` previously attached outcomes only through coordinator run IDs. A committed direct message could therefore be acknowledged without receiving its task outcome card, or wait for a later model reply to host one.

`src/work-summary.ts` now exposes exact visible fact-message IDs from existing report records. The metadata query is bounded to 256 recent visible facts, eight per work row and sixteen per grouped task. `web/src/lib/chat/outcome-hosts.ts` prefers those exact messages over a shared run's unrelated reply. Existing run matching remains a fallback when bounded history omits the direct message. This adds no model turn, network read or durable store.

`web/src/components/chat/worker-update.tsx` keeps a short worker-reported summary visible with “Worker finished” or “Worker failed.” A saved handoff summary leads when present. The full report remains expandable. This does not mark the task accepted, integrated or shipped. Successful routine progress bookkeeping no longer creates extra “Worked” rows; failures, results and approval requests remain visible. The new frontend has not been visually accepted in a running app.

## Context management research

The user's concern about one long chat is reasonable, but the inspected delays do not by themselves prove semantic context degradation. They establish model-capacity failures, unnecessary plan paging and repeated coordinator bookkeeping. The visible conversation can remain continuous while the model receives bounded working context.

- [OpenAI's harness engineering article](https://openai.com/index/harness-engineering/) recommends a short map to durable, structured knowledge. [OpenAI's compaction guide](https://developers.openai.com/api/docs/guides/compaction) describes reducing the model's context while retaining continuation state.
- [Anthropic's context engineering article](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) combines compaction with external structured notes and clearing redundant tool results. Its [long-running harness article](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents) warns that compaction alone can leave unclear state and uses incremental work with durable progress artifacts.
- [Grok Bot's design article](https://x.ai/news/designing-grok-bot) separates persistent Bot identity from conversations and scopes memory to the relevant role. [Its memory documentation](https://cursor.com/help/grok-bot/memory) says resetting a conversation retains memory, files, routines and settings. This documents product behavior, not its internal compaction algorithm. [xAI's API compaction documentation](https://docs.x.ai/developers/advanced-api-usage/context-compaction) describes a separate API capability; it does not establish how Grok Bot implements compaction.

The recommendation for Tot is to preserve SQLite as the authoritative task history, maintain the bounded task capsule already implemented here, retrieve project details only for the current task, and keep routine state projection and result delivery out of model turns. Native compaction should occur at supported safe boundaries, preserving exact task and worker identities, constraints, decisions, unresolved risks, evidence references and stops. A fresh context must recover those records without rereading the full transcript.

The read-only T3 reference already has `IdleCompactionService.ts` and `IdleCompaction.ts` under `apps/server/src/orchestration-v2`, with `/compact` semantics in `packages/contracts/src/orchestrationV2.ts`. Those interfaces must be compared with Tot's pinned backend before enabling an idle-compaction policy. No compaction command, context reset, model switch or new summarization runtime was implemented or executed in this research pass. Live compaction/resumption acceptance and coordinator wake coalescing remain work to verify.

## Live responsiveness finding

Read-only inspection identified provider capacity failures, repeated follow-through bookkeeping and stale attention from retained message questions. Private measurement records and live run identifiers are excluded from this integration.

- Provider capacity failures can delay multiple messages. A UI label or source-only policy change cannot remove that delay.
- Repeated plan paging and oversized replacement attempts delayed a simple correction. `src/ordered-work.ts` now directs an absent task to existing task controls and rejects unnecessary global-plan paging repair. The root policy calls for a brief acknowledgement before bookkeeping on a simple correction.
- An old message-based question remained pending after its run completed. Both frontend status paths treated every pending native request as a current wait. The server already treated message-based questions as nonblocking.

`src/chat/request-state.ts` now shares the blocking predicate and separates current attention from retained questions. A newer human message or a pending local send clears attention from an older nonblocking question. Background control messages do not clear genuine current questions. Live approvals and blocking questions keep their gates. No request is answered, dismissed or deleted by this presentation fix.

`web/src/components/chat/background-activity.tsx` and `web/src/hooks/use-companion-mood.ts` now subscribe to the session's local receipt as well as native events. Sending and accepted work can appear before the streamed run arrives. `web/src/lib/chat/session.ts` prevents a later bounded history snapshot from interpreting an old acceptance receipt as active work.

The running Tot session used instruction version 33. This branch prepares version 36. No running app was updated, and no model, effort or service-tier setting changed. The screenshot and native SQLite state were inspected; the changed frontend has not been visually accepted in a running browser or desktop app.

## Remaining acceptance limits

The final default native root measured 7,602 bytes with an empty store and the native backend selected. Its optional guides measured 5,328 bytes. The legacy root measured 6,955 bytes. These are static byte counts, not token or latency benchmarks. Instruction tests retain the native 12,000-byte total limit and an 8,500-byte root limit. Controlled tests check that duplicate verification shares one source read and cached repeated reads make none.

The final typecheck comparison found 145 baseline diagnostics and 144 remaining diagnostics, with no new diagnostic signatures. The scoped UI change also narrows the model caption to a supported string. `npm run typecheck` still fails in `tsc`; its subsequent native typecheck stage did not run. Existing desktop, browser, build-script, frontend and fixture diagnostics remain outside this focused pass. No diagnostic was suppressed.

Hosted CI and required-check enforcement remain unverified for this local branch. The previously inspected CI run could not start because of the Actions budget, and main had no effective branch protection. Those settings were not changed. Signing, notarization, physical Mac and Tailscale acceptance, live request-focus recovery, long compaction and actual token or latency savings remain unverified. Provider shell access remains governed by upstream grants. No release, installation, app restart or live provider mutation ran.

## Local source verification

The combined integration remains local and uncommitted on the original base. Version metadata stays at `0.6.0-alpha.35`, with new changes under Unreleased. This is merge preparation, not a release, build, installation or runtime acceptance.

Focused checks cover milestone persistence and authorization, the workflow's fixed harness files, direct source recovery and responsiveness, cookie import and Linux storage, provider configuration boundaries, and conversation paging/reconnect. Their exact commands and receipts are supplied separately in the integration handoff. No package installation, build, lint, full suite, new typecheck, independent general review, changed-frontend browser inspection or live latency benchmark ran during integration.
