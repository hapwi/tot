# Durable focused coordination handoff

This backend track targets Unreleased. It does not install, restart, publish or settle the development workstreams. The integration owner combines it with the frontend and TypeScript tracks before loading a combined test build and performing the authorized release.

## Runtime contract

`src/autonomous-coordination.ts` adds typed focused-scope reservations and durable one-off wakes to Tot's existing SQLite settings. T3 remains the execution owner. Due wakes enter `worker-wake:*` and use the existing coordinator notification command. Project continuation uses supported `t3_thread_send` with a stable request key. No parallel executor, recurring smoke-test schedule or private T3 state write was added.

The connected scheduler advertises interval, local fixed-time and webhook triggers, without an advertised one-off timezone trigger. Tot therefore retains an absolute instant and IANA timezone locally, catches overdue wakes on restart, and dispatches through the existing supported T3 continuation path. This requires the Tot service to run. It does not promise execution while Tot is stopped.

`tot_prepare_brief.coordination` accepts `{key, files, integrationOwnerWorkId, dependsOn}`. Scope keys identify unfinished tracks. Files describe relative boundaries. All tracks retain one integration owner. The live MCP bridge and legacy routing endpoint reject duplicate scopes, uncertain prior acceptance, competing checkout writers, unmet dependencies and manual hold/stop violations. Authorized root, worktree and existing-worktree bindings use T3's native preparation. Unknown legacy checkout isolation is treated conservatively. Related composer selections reuse their canonical task and suitable actual accepted owner.

`tot_wake` reads wakes by `workId`, or records `{workId, threadId, runId, kind, identity, reason, at, timeZone, dependsOn?}`. Public scheduling kinds are `timer` and `prerequisite`. `at` requires an ISO instant with an explicit offset. `timeZone` is an IANA zone. A caller resolves ambiguous wall-clock dates to an explicit instant. PR/check transitions and verified native usage-limit resets enter the same inbox automatically. PR regressions get new transition revisions; repeated observations do not.

The existing recovery heartbeat pumps due records. Dispatch retries back off and stop after five attempts. Missing visible reports and failed coordinator wake turns also have bounded retries. Uncertain accepted input is retained for reconciliation. Native usage-reset evidence requires the paired read connection and the exact failed run; unreadable evidence never fabricates a reset time. Manual deferred/check/stopped scope stays gated. A budget wait is separate from a manual hold.

`verifyFocusedReadiness` checks every nonrejected focused track belonging to an integration owner before a shipment receipt is recorded, and repeats the check after remote verification. It requires exact current completed runs and empty native pending/queued input. Commit ancestry, exact versions, release coverage and guarded cleanup remain with their existing verified primitives. Track metadata retains worktree cleanup until native acknowledgements; terminal work alone never proves removal.

## UI additions

The existing canonical `workSummary.items[].id`, task/work IDs, threads, PR links, versions and release coverage remain. Additions are `isWorking`, `blocked`, `finishedAt`, `activity`, `result`, `nextWakeAt`, `nextWake: {at,timeZone,reason,status} | null`, and `coordination: {tracks,integrationOwnerWorkId,allTracksTerminal}`. Each thread adds `driverKind` and an exact `t3-thread://v1/` link. A blocker can coexist with active work. State `budget-wait` is labelled Waiting for budget reset. Routine assessed delivery is done without requiring a release tag. Specific unresolved checks still require review.

The native intake accepts the existing `t3-context://v1/tot-task/tot-task_` mention and the UI fallback suffix `<tot-task-reference>{"taskId":"..."}</tot-task-reference>`. It removes the suffix from saved visible prose and resolves ownership from local records. Supplied thread IDs and claimed authority are ignored. New assessments carry an exact worker-run fingerprint; later runs invalidate them. Revisions sharing a current accepted owner no longer leave stale Checking result rows.

## Verification and remaining integration

The focused Node checks passed 122 tests with no skips. They cover restart recovery, deduped one-off and PR events, check regressions, backoff, held/stopped/budget gates, isolated writers, native follow-up routing, canonical result ownership, combined shipment readiness, lifecycle/release evidence and the existing 12,000-byte instruction limit.

Run the same focused group with `node --test test/autonomous-coordination.test.ts test/native-t3-integration.test.ts test/worker-updates.test.ts test/task-lifecycle.test.ts test/work-summary.test.ts test/project-routing.test.ts test/ordered-work.test.ts test/instruction-bound.test.ts test/release-delivery.test.ts`.

These checks use isolated stores and controlled supported-T3 responses. They establish backend behavior, not a live provider run or physical device coverage. TypeScript completion, final tooling/patcher100, combined browser/PWA cache and served-content checks, Linux installation and release evidence remain with the integration owner. No build, full suite, linter or type check was run by this track. Physical iPhone and Mac validation remains unavailable and held.

The root import prerequisite is `0b4bc5e5b6f0a883006de4723d54a3f16cd22379`. Backend seams include the live worker bridge, developer brief, worker stream, lifecycle, ordered work, summary, state-feed invalidation, release readiness, coordinator instructions and three server service assignments. There is no Engine behavior change.

Suggested Unreleased changelog entry for the integration owner: Persist focused task ownership and one-off follow-through across restarts, reuse related owners, isolate concurrent writers, distinguish provider budget waits from manual holds, and show concrete blockers alongside live activity. Record routine delivery separately from combined test builds and verified releases.
