# Tot routines

Ask Tot in the ongoing chat to create a routine, for example: “Every day at 9 AM in America/Phoenix, summarize what we worked on, what is still open, and anything that needs my attention. Check T3 when needed.” Tot should confirm the saved timezone and next run time. The example itself does not create a schedule.

Tot owns the schedule and run history in its private `tot.sqlite` database. Its `tot_routine` tool supports one-time dates, daily/weekday wall-clock schedules, intervals, updates, pause/resume and deletion. Settings → Routines shows these Tot records. The regular T3 scheduling tools are excluded from Tot's worker gateway; existing schedules in T3 are left untouched and are not imported or duplicated.

For a one-time job, ask “Tomorrow at 9 AM in America/Phoenix, remind me once to review my priorities.” Tot saves `{type:"once",runAt:"<ISO timestamp with UTC offset>"}`, confirms the date and timezone, and retains the result in history. The occurrence waits through downtime or a busy conversation, then runs once. It does not repeat after success, failure, or restart. Pausing a one-time job before it starts cancels its waiting occurrence; after its time passes, rescheduling requires a new future date.

The Tot host must be running. A due occurrence waits while the conversation is busy or unavailable. After downtime, missed occurrences coalesce into one catch-up run. Each routine runs at most one occurrence at a time. Pausing stops future dispatch and cancels an occurrence that has not started; it does not interrupt a running response. Deleting retains history. Changing a routine cancels its unstarted occurrence and uses the new schedule going forward.

Routine execution enters Tot Chat as a system notification, with the saved prompt and a durable command identity. Uncertain acceptance is reconciled rather than sent again. Routines can inspect Tot records and use ordinary T3 tools for project information or authorized work. They do not grant extra permission for deployments, external messages, destructive work, or resuming stopped assignments.

This requires the updated Tot host. A newer frontend connected to an older host shows an update notice instead of presenting T3 scheduled tasks as Tot routines. No existing host data or schedules are changed by preparing the code.
