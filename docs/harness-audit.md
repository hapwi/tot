# Harness reliability and efficiency — 2026-10-23

This pass covers native chat RPC/recovery, MCP discovery, worker result queues, pending questions, routine persistence and compact memory retrieval. It builds on the pause/model-selection fixes in [PR #114](https://github.com/hapwi/tot/pull/114). It does not establish that all bugs are fixed or that Tot has Grok Bot feature parity.

Reference: read-only `t3-tot-checker` at `c58d558e10e3fb238afc62746a857c6bfa764296`; Tot's pinned backend remains `16918b57d6754d6f145e9b6367c825aa31a740da`. Compared the affected behavior with T3's scoped RPC sessions, supported orchestration contracts and Tot's existing browser RPC socket ownership/cancellation. No upstream files, backend pins or dependencies changed.

## Findings fixed

| Area | Failure or wasted work | Change |
| --- | --- | --- |
| Native tools | Every tool call fetched the tool schema list again | Share in-flight discovery and cache for 30 seconds per credential-scoped client; failed requests are evicted and live source checks remain |
| Work state | Replayed identical state changed timestamps, wrote SQLite and invalidated consumers | Only update when a stored field changes |
| Routines | Unchanged running polls rewrote run/summary records and notified clients | Conditional UPSERTs and notifications on actual changes |
| Memory | Compact reads constructed two profiles and discarded a conversation search | Construct the requested compact profile once and skip the discarded search; normal history reads retain their defaults |
| Questions | Legacy ownership loaded entire transcripts; completed owners could throttle a shared active thread for two minutes | Query provenance IDs only when needed and prefer active ownership for polling |
| Remote questions | The tool rejected accepted remote workers by comparing against the primary host | Require the accepted worker's exact environment and thread |
| Chat transport | An old socket could reject requests on its replacement; timed-out RPCs retained server work | Bind requests/frames to their socket and send the supported RPC interrupt on timeout; uncertain mutations are never automatically resent |
| Chat recovery | Successful subscription completion left the live flag set; automatic reviews could outrun a saved user message | Reset subscription state on either completion outcome and recover accepted user input first |
| Worker queues | Batch limits applied before environment, retry and stop filters; obsolete reports could permanently occupy the fact batch | Select eligible work before limits, scope terminal searches by computer, and settle acknowledged wake records |
| Worker target scans | Ordinary chat history was loaded while looking for worker assignments | Select work with worker records and parse selected wake rows without rereading each setting |

Ownership, stop and acceptance checks remain at the point of action. The queue changes preserve task-owned primary wakes, remote environment isolation, exact accepted runs, uncertain receipts and retry backoff.

## Evidence

Targeted fixtures, not production benchmarks:

- 25 concurrent native catalog reads use one RPC. Expiry, failure and credential-client replacement trigger fresh discovery.
- 1,000 identical work updates cause zero writes/consumer invalidations; a real status change produces one update.
- 20 unchanged running routine polls cause zero additional database writes or consumer invalidations.
- Compact memory retrieval builds one profile and performs no discarded conversation FTS search.
- Ready results pass 40 earlier wakes from another computer, delayed retries or stopped runs. Ready facts pass 40 delayed, unfinished, stopped or expired reports.
- Regressions cover stale socket close/frames, timeout cancellation, clean subscription completion, user-input priority, remote question ownership and shared active-worker polling.

160 distinct targeted checks passed across `harness-efficiency`, `chat-rpc-recovery`, `pending-input`, `routines`, `worker-updates`, `tot-native-orchestration`, `chat-stop-gate`, `chat-source-recovery`, and the two retrieval/budget checks in `personal-memory`. No full suite, build, lint or typecheck was run. No live provider/UI exercise, desktop installation or service restart was performed.

## Competitive scope and remaining evidence

[Grok Bot's official overview](https://docs.x.ai/grok-bot/overview) describes persistent cloud computers, browser/terminal/app access, specialized bots with their own context, collaboration and reusable routines. Its [launch announcement](https://x.ai/news/introducing-grok-bot) also describes concurrent specialists and continuous background work.

Tot already has persistent chat/state, scoped memory, T3 worker delegation, native browser/tool access, routines, permission boundaries and durable result receipts. This pass strengthens those engineering workflows. Tot's local-first product does not provide an equivalent hosted always-on computer, general app-integration catalog, demonstration-based workflow learning or shared multi-bot group-chat product. Those are separate capabilities, not completed bug fixes.

Live acceptance still needs measured send-to-first-output and worker-completion-to-visible-result latency, model turns/tokens per completed task, and a session exercising pause → reconnect → model switch with remote workers and a burst of completions. Fixture operation counts do not establish real-world latency, cost savings or behavioral parity. Silent network stalls, very large retained histories and broader capability expansion remain outside this pass's verified coverage.


## Browser, messaging and specialist follow-up

The subsequent user-reported gaps and the Claude Duet comparison are covered in [shared browsing and specialists](shared-browser-and-specialists.md). This follow-up uses Tot’s own backend, not the regular T3 app’s browser.
