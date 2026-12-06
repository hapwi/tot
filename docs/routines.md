# Tot routines

Ask Tot in the ongoing chat to create a routine, for example: “Every day at 9 AM in America/Phoenix, summarize what we worked on, what is still open, and anything that needs my attention. Check T3 when needed.” Tot should confirm the saved timezone and next run time. The example itself does not create a schedule.

Tot owns the schedule and run history in its private `tot.sqlite` database. Its `tot_routine` tool supports one-time dates, daily/weekday wall-clock schedules, intervals, updates, pause/resume and deletion. Settings → Routines shows these Tot records. The regular T3 scheduling tools are excluded from Tot's worker gateway; existing schedules in T3 are left untouched and are not imported or duplicated.

For a one-time job, ask “Tomorrow at 9 AM in America/Phoenix, remind me once to review my priorities.” Tot saves `{type:"once",runAt:"<ISO timestamp with UTC offset>"}`, confirms the date and timezone, and retains the result in history. The occurrence waits through downtime or a busy conversation, then runs once. It does not repeat after success, failure, or restart. Pausing a one-time job before it starts cancels its waiting occurrence; after its time passes, rescheduling requires a new future date.

The Tot host must be running. A due occurrence waits while the conversation is busy or unavailable. After downtime, missed occurrences coalesce into one catch-up run. Each routine runs at most one occurrence at a time. Pausing stops future dispatch and cancels an occurrence that has not started; it does not interrupt a running response. Deleting retains history. Changing a routine cancels its unstarted occurrence and uses the new schedule going forward.

Routine execution enters Tot Chat as a system notification, with the saved prompt and a durable command identity. Uncertain acceptance is reconciled rather than sent again. Routines can inspect Tot records and use ordinary T3 tools for project information or authorized work. They do not grant extra permission for deployments, external messages, destructive work, or resuming stopped assignments.

A routine can belong to Tot, a saved persona (`actAs`), or an explicit registered local Tot-owned project (`projectId`). Persona jobs continue in that persona's private thread. For a project job, Tot prepares the normal task brief and launches a separate contract-bound native project worker for each occurrence; it does not reuse a permanent catch-all thread. Choose the project explicitly when asking Tot to schedule the job. A prompt mentioning a project does not bind its owner, and a routine cannot select both a persona and a project.

You can also ask a persona or project bot in its own chat. It can inspect its schedules and run history, or create, edit, pause, resume and delete routines you authorize there. Tot derives the owner from the chat. A project worker works with the routines for its assigned project, not another project or persona.

Project ownership retains its exact environment and folder, plus the scheduling turn's runtime ceiling and Plan mode. Tot checks the live project registration when saving execution settings, resuming and dispatching. You can rename a routine while its project is unavailable without changing its schedule or owner. A changed or unavailable target stays pending with its real error. It is never redirected to another project or regular T3. Related corrections keep the occurrence's accepted worker. Restart and uncertain dispatch retain exact receipt identities. Settings labels the saved owner, and project run history waits for the exact worker result to reach Tot chat before showing “Run finished.” The usual task activity and main-chat result remain attached to that worker. Finishing Tot's intake turn alone is not completion or shipment.

This requires the updated Tot host. A newer frontend connected to an older host shows an update notice instead of presenting T3 scheduled tasks as Tot routines. No existing host data or schedules are changed by preparing the code.

## Event-driven routines

Ask Tot to create an event routine with an explicit scope, for example: “When CI fails on a Tot-owned PR in owner/repo on the feature branch, summarize the failure. Run at most three times per day. Keep the existing task owner and do not merge.” The `tot_routine` schedule is `{type:"event",event:"ci-failed",repository:"owner/repo",branch:"feature",maxRunsPerDay:3}`. Supported events are `ci-failed`, `review-changed`, `conflict`, `pr-state` and `webhook`. Optional `taskId` restricts the trigger to one existing task. Filters are exact; repository names are case insensitive. The saved IANA timezone defines the daily cap.

PR events come from Tot's recorded linked PR observations and follow that task's event policy. They are not an organization-wide GitHub listener. A task's Background follow-through controls choose Wake Tot, Keep as context or Ignore separately for CI, review, conflicts and PR state. Only the event types set to Wake Tot can start an event routine. A project routine also needs a linked worker in its saved project and environment. Matching the repository alone does not establish which project owns the work. The task's daily reaction ceiling applies across all its PRs and resets at midnight UTC. Context stays available to Tot through task inspection without waking a model. Holds, stops, pending decisions and action-specific approval gates remain binding. A changed PR head is new check evidence even when aggregate check counts are unchanged.

Each webhook uses a stable delivery ID. Tot persists an accepted event before acknowledging it. When a run is active, up to 20 additional deliveries can wait in arrival order. Repeating an accepted ID returns its current status and run ID. Pausing or changing the routine cancels waiting work. The daily limit counts accepted deliveries in the routine’s saved timezone. PR observations continue to group into a pending run, keeping the five most recent additional payloads.

To connect a sender, create a webhook routine, then open **Tasks → Scheduled → Webhook connection**. Copy the endpoint and its one-time key. Replacing the key invalidates the old one. Send a JSON POST of up to 32 KB with `Content-Type: application/json` and `Authorization: Bearer <key>`.

```json
{ "id": "stable-delivery-id", "repository": "owner/repo", "branch": "feature", "data": { "message": "Build failed" } }
```

A 202 response reports the run or an ignored filter mismatch. A full queue or exhausted daily allowance returns 429 with a `Retry-After` delay in seconds. Retry the same ID after that delay, or after a network failure. A paused routine returns 409. The routine’s saved scope and approvals govern every run.

For deliveries that must survive the host going offline, an optional [webhook relay](routine-webhook-relay.md) can hold them on a second reachable machine. Direct webhooks need only the Tot host and the sender.

## Tasks and review

Tasks opens even when empty. Active collects work in progress, open decisions and reviewable results; Up next keeps queued, partial and held work; Scheduled lists Tot's routines; Resolved retains completed results beyond the compact activity bar's short retention window. History loads in pages of 50. Add a task opens a draft in the ongoing conversation rather than starting work without an instruction.

Selecting a task opens its details. Needs you shows current pending questions and an unresolved review's recommendation when one was recorded. Review result combines the exact accepted worker's summary, files, checks, posted proof, risks and unfinished scope. Check labels distinguish worker reports from independently verified native command results. New handoffs retain the live linked PR heads observed at report time. A different head marks the report stale; missing or older bindings are not called current. A head binding says which PR snapshot accompanied the report, not that every possible acceptance check ran. Viewing or answering a review does not authorize merge, release, installation or restart.
