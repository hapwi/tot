# Harness efficiency and reliability evidence

This work starts from published alpha.27 (`1a1c0a90` main receipt), plus the pending
browser/UI work in this checkout. It does not replace Tot's runtime or any provider adapter.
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
| Long roster / missing IR | A truncated full-page snapshot cannot establish absence. | Pending patch 0020 tests a literal “Injured reserve (IR): Empty” beyond the text limit: confirmation searches scanned content before truncation, while unread frames remain unknown. The fixture performs **0 screenshot calls** and **0 locator actions** for confirmation. This is a synthetic page, not a new Sleeper account test. Locator guidance now gives the exact `aria-ref=<ref>` syntax. |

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

Remaining live acceptance is a paired before/after run with the same provider/model/options,
on the same ordinary task and requesting device. Measure acknowledgment, first reply,
dispatch acceptance, result delivery, closeout and errors separately. Physical Mac/Tailscale
latency and a live two-task provider scheduling comparison remain unmeasured.
