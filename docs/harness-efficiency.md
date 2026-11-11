# Harness efficiency and reliability evidence

The controlled checks below started from published alpha.27 (`1a1c0a90` main receipt),
and their implementation shipped in alpha.28. The post-release live measurements below
compare the alpha.28 package with the measured follow-up fixes. It does not replace Tot's runtime or any provider adapter.
Measurements below distinguish the running alpha.27 trace from controlled harness checks.
The new server changes are not installed merely because Vite serves the new UI.

## Responsibilities

Tot owns intake identity, durable ownership/acceptance records, task gates, result delivery,
request closeout, device routing and its MCP gateway. Its bundled T3-derived backend owns
native child execution and provider sessions. Codex, Claude and other adapters own their
provider protocol and inference. Regular T3 is a separate project-worker environment.
No separate agent runtime, provider SDK or speculative replacement was introduced.

## Current evidence and changes

| Workflow | Baseline | Result and evidence |
| --- | --- | --- |
| Task-owned wake focuses its original request | The observed failed call said “Only a genuine user turn or its own request check can reconcile intake.” Its saved control was task-owned with the same session/epoch and original assignment. The real coordinator fixture reproduced this rejection before the change. | The wake now validates the existing source/assignment boundary, then may reconcile only its original request. Closeout succeeds after the originating turn ends. Foreign requests, stale epochs, explicit stale revisions, stops and holds still fail. Intake closeout grants no task acceptance or shipment. |
| Redundant request preparation | Live alpha.27 run ordinal 1468 made read, retain and focus calls between 09:10:24.647 and 09:10:32.172 UTC. The three calls took 131, 98 and 132 ms: **361 ms inside tools across 7,525 ms elapsed**. | Current bound request identity/revision may be omitted safely. Another owner still requires explicit selection and its revision. Accepted child dispatch already retained its request automatically; instructions now stop requiring focus for current-request dispatch. This removes required preparation calls, but a live model's adherence has not been benchmarked. |
| Request source verification | Controlled signed-gateway baseline without shared-projection reuse makes **2 projection reads** for one request operation. | The same invocation now uses **1**, preserving current session/run and authority checks. A later invocation reads again. |
| Repeated catalog discovery | Prior marker-only behavior still fetched the backend for every read. Ten sequential reads required ten fetches. | **10 warm reads → 1 backend fetch**, with separate native/regular-T3, credential, run and exact-query scopes. TTL is ten seconds. `fresh:true` bypasses the cache; expiry, a new credential or an error recovers fresh data. This reduces backend calls, not the number of model calls if a model unnecessarily keeps asking. |
| Two accepted children while another user message arrives | Existing native receipts already preserve original ownership. | Controlled real-gateway check starts two in-flight calls, accepts an unrelated user message, releases both acceptances, then recreates the router. Exactly **2 dispatches, 2 retained children, 0 replayed dispatches**, both still owned by the first request. Existing result-recovery checks retrieve the saved original result after a router restart without reopening execution. This does not prove a provider will choose to dispatch two merely planned tasks quickly. |
| Browser action and observation | Alpha.27 already shipped a compound action, genuine text-only capture and persistent transport. These were not rebuilt. | Focused checks retain **1 model tool boundary, 1 target resolution, 2 backend operations** for an action/observation pair. Authority or route changes prevent later steps; observation failure never replays a successful action. |
| Long roster / missing IR | A truncated full-page snapshot cannot establish absence. | Patch 0020 tests a literal “Injured reserve (IR): Empty” beyond the text limit: confirmation searches scanned content before truncation, while unread frames remain unknown. The fixture performs **0 screenshot calls** and **0 locator actions** for confirmation. This is a synthetic page, not a new Sleeper account test. Locator guidance now gives the exact `aria-ref=<ref>` syntax. |

The 7,164 ms outside the three observed bookkeeping calls is not proven provider inference
time. It includes unseparated continuation/scheduling/transport work. No claim of a measured
percentage speedup, Mac latency improvement or provider-to-provider comparison follows from it.

## Timing future live runs

The dev UI separately verified that a working card preserves the same DOM element across a
1,400 ms empty handoff and removes it after sustained completion. Its bounded display grace
is 1,600 ms; this changes presentation only. Project disclosures were checked against the
an existing project activity and its loaded favicon. No model messages were sent by these UI checks.

`TOT_HARNESS_PERFORMANCE=1` enables `tot.harness` JSON records with only phase, outcome and
duration. Stages cover dispatch acceptance through Tot's command path, source projection,
request reconciliation, cold catalog fetch, first/final native reply timestamps and request
closeout. Native web dispatch is still proxied by the backend; its client acknowledgment and
visual paint time are not falsely presented as Tot command timing.

First/final reply values use native message timestamps against the saved request time;
closeout uses host observation time. They are broad latency boundaries, not isolated inference
or network measurements, and replay/clock differences must be excluded in a live benchmark.
No prompt, tool arguments, outputs, URLs, identities or credentials are logged.
`TOT_BROWSER_PERFORMANCE=1` retains the separate verification/action/wait/observation timings.

Relevant focused checks:

- `test/chat-request-retention.test.ts`: wake closeout, identity defaults, gates and restart/intake behavior.
- `test/tot-native-orchestration.test.ts`: signed gateway counts, concurrent accepted children, durable result reads and catalog recovery.
- `test/catalog-cache.test.ts`, `test/harness-performance.test.ts`: cache counts/expiry/isolation and metadata-only timing.
- `test/browser-action-observation.test.ts`, `test/browser-observation-bounds.test.ts`: action/observation counts, literal evidence, bounds, unread frames and no replay.

Physical Mac/Tailscale latency and an actual account's browser roster remain unmeasured.
The local live-provider overlap workflow is now recorded below; it does not establish a
browser latency improvement or isolate provider inference time.

## Live overlap investigation after alpha.28 publication

Alpha.28 was published before these measurements. The fixes in this section subsequently shipped in
[alpha.29](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.29). The [sanitized measurement record](measurements/2026-10-24-overlap.json)
identifies the baseline release commit and hashes the three changed runtime source files.

Real GPT-6.1-Sol turns used Codex, high reasoning effort, default service tier and full-access
mode in an isolated Linux host/backend. Both children were checked through their own thread
projections and inherited the same model, options and mode. Installed Tot services and the
user's active conversation were not replaced. T3's reference uses authoritative snapshots
plus ordered event replay; its steering policy keeps a live run and can start a new turn when
steering is late. Tot keeps that contract and its separate request ownership records.

The fixture asks for two native background jobs: alphabetize/count a repeated list of names,
and give three points on clear background work with one main conversation. A second user
message asks for 17 + 25 as soon as the first child appears. The observer uses Tot's public
bootstrap, websocket commands and thread stream. Counts below include model tools only.

| Observed outcome | Published alpha.28 sample | Final follow-up sample |
| --- | --- | --- |
| Accepted/completed children | 1 / 1 | 2 / 2 |
| Children retain original owner | Yes, for its one accepted child | Yes, for both |
| Combined requested results delivered | No | Yes: five distinct names, alphabetically, and three points |
| Original / follow-up intake | Pending / addressed | Addressed / addressed |
| Model tool calls | 9 | 9 |
| Failed model tool calls | 4; workflow did not recover | 1 stale invocation rejected, then safely recovered |

The final task and follow-up acknowledgments took **14 ms and 10 ms**. The answer to the
follow-up appeared in the observer stream after **3,118 ms**. Both jobs and the observed
runs were terminal after **50,423 ms**. Those are single observed boundaries, not browser
paint times or isolated inference measurements. Host stage counts/ranges are in the record;
stages overlap and their durations must not be added to infer provider time.

The investigation reproduced and corrected four concrete defects:

- Importing newer steering state inside a gateway call invalidated its own invocation guard.
  Re-pin only after validating that snapshot, preserve the entry owner for an already arriving
  same-run operation, and still reject session changes during asynchronous verification.
- A request-check scope omitted an original request while its child was running. Keep the
  pending original owners in a check triggered by other unfinished work, without waking solely
  to wait. Supply current revisions and accepted child IDs rather than searching project tasks.
- A child arriving after its parent could leave intake pending without another closeout check.
  Recheck only that original completed run, using its durable review key to prevent repeats.
- Completion adoption opened a transaction inside the stream handler's transaction. SQLite
  rejected it and the client closed the stream, producing later synchronization failures.
  Savepoints now preserve nested atomicity and defer notifications until outer commit.

One additional usability correction accepts concrete `evidence` for `addressed` when `reason`
is omitted. Cancellation and resumption still require their own reason and exact current-user
words. A real live sample exposed the mismatch before it was covered by a focused regression.

Intermediate samples are retained in the record: one had no failed tools but attributed a child
to the wrong request and left intake pending. It was not accepted as success. The final sample
retained one intentional stale-source rejection; exactly two child acceptances and the original
owner records establish that recovery did not duplicate accepted work.

**Limits:** these are diagnostic workflow samples, not randomized latency trials. The baseline
had preceding short turns; the final overlap sample used a fresh thread. Separate short-turn
samples ranged from about **1.7 to 43.2 seconds** before the first observed reply, despite
acknowledgments below 50 ms. The slow no-tool reply remains unattributed across provider
queueing, inference and runtime scheduling. No general percentage speedup or p50/p95 claim is
supported. No real Mac, Tailscale or account roster benchmark was performed. Fifty focused
checks cover the affected request/gateway paths and nested commit/rollback behavior; no full
suite, lint, typecheck or new package build was run during measurement. The subsequent
alpha.29 release workflow built, verified and smoke-checked both platform packages.

## Ordinary-chat delay and redundant replies

A later live alpha.28 greeting was one accepted user message and one provider run. The run
started 1,344 ms after the message. Its reported context compaction lasted **146,184 ms**;
the first assistant message began after **152,523 ms**. The provider then emitted a second,
slightly personalized greeting as a distinct message. No tool calls ran. This was redundant
provider output after a long context refresh, rather than evidence of a duplicated send.

Policy revision 33, shipped in [alpha.30](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.30),
requests one final reply for ordinary chat, without tools or commentary,
including after compaction. The compact card shows “Refreshing memory” only for an active
reported compaction item on the current run, then returns to its intent caption. Other routine
phase changes retain their stable caption. The full transcript remains provider-owned.

Twelve focused instruction-bound and activity-caption checks pass. The changed policy has
not been verified against another live compaction of the long conversation. This presentation
and guidance change does not establish shorter provider compaction or a zero-duplicate rate.

## Concurrent discovery and tool presentation (2026-11-11)

The current pass compares the exact Tot parent source at
`266a73e4cdbf44693099160cf2e031fa4548f13c` with the modified cache and project-tool presentation.
[The measurement record](measurements/2026-11-11-catalog-burst.json) contains source hashes,
Node version, sample count and fixture settings. Reproduce it from the repository with:

```sh
node scripts/benchmark-catalog-burst.ts 266a73e4cdbf44693099160cf2e031fa4548f13c
```

| Controlled workflow | Parent source | Current source |
| --- | --- | --- |
| Ten concurrent identical cold catalog reads | 10 backend requests; p50 40.80 ms, p95 42.00 ms | 1 backend request; p50 4.84 ms, p95 5.03 ms |
| Ten warm catalog reads | 0 backend requests; p50 0.76 ms, p95 0.84 ms | 0 backend requests; p50 0.69 ms, p95 0.76 ms |
| 500 warm project tool-list reads | Rebuilt each presentation; p50 1.13 ms, p95 1.23 ms | Reused the current presentation; p50 0.08 ms, p95 0.16 ms |

The cold fixture serializes backend observations with a 4 ms artificial delay. Twenty samples
follow three warmups. These are host-side microbenchmarks, not provider inference, network,
physical Mac, Tailscale or whole-task timings. Warm discovery was already fast; its small timing
difference is not a claimed user-visible speedup. Model tool boundaries remain ten, and response
bytes remain unchanged. The changes remove redundant backend work and repeated schema allocation.

Identical in-flight catalog observations share only the same credential/run/query scope.
`fresh:true` starts a new observation; an older late result or failure cannot overwrite or
invalidate the fresh cache. Errors are not cached. Pure project-tool schemas are reused only
while the raw catalog array and availability of remote environment choice remain unchanged.
A refreshed catalog replaces that presentation. These caches do not establish authority.

The signed-gateway regression uses actual Tot request/ownership checks with fixture RPCs: ten
concurrent signed calls still make ten live authority projection reads, while making one catalog
request. Ten subsequent warm calls still make ten authority reads and add no catalog RPCs. The
existing request-operation regression confirms one projection is reused within an invocation,
instead of fetching it twice; a later invocation must validate again. No permission/stop checks
are cached, and no model or account action runs in these checks.

The read-only T3 reference at `c82e1ba515c88922306a92a42c5ff1b0f686205f` routes
`apps/server/src/mcp/toolkits/orchestrator/handlers.ts` directly into
`OrchestratorMcpService.capabilities`, which reads caller, providers and settings in-process.
Tot additionally validates its persistent request owner before forwarding to its own backend.
Those architectures have different boundaries, so the controlled Tot before/after result is
**not** a live T3 speed comparison or proof of parity across all orchestration, tools or UI.
Provider scheduling, first-token latency, full conversation painting and physical-device capture
still need comparable end-to-end measurements before any broad performance claim.

Focused checks: `test/catalog-cache.test.ts`, `test/compact-tool-context.test.ts` and the
`concurrent discovery`, `request tools reuse` and `catalog` cases in
`test/tot-native-orchestration.test.ts`.
