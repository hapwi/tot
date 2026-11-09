# Home capabilities in Tot

The implementation reference is [T3 Home PR #15975](https://github.com/pingdotgg/t3code/pull/15975), read at `b5d05a6ebf3c0b99a097f2a197983cb1203669c6`. Its MIT-licensed watch and routing design informs Tot's implementation. Tot keeps its own persistent host, conversation, task ownership and backend. It does not add a second Home chat or require a desktop renderer to broker background work.

## Existing foundation

Tot already owns project registrations, model-selectable native project launches, related worker messages, task controls, durable assignment receipts and automatic result/question delivery. Those assigned runs keep that delivery path. Existing external T3 references retain their original environment/thread/run identities.

## Host watches and organization

`tot_thread_watch` adds explicit watch, unwatch, watch-all and unwatch-all operations for visible project threads on the current Tot host. Existing history is a baseline. Subsequent completion, failure, interruption, question and approval transitions become reports. Private coordinator/persona threads and nested native children remain on their own delivery paths.

The host saves observations, per-thread enrollment sequences, the shell cursor, pending events and the exact in-flight batch. Reconnect resumes the cursor. Batches wait for an available conversation and retry the same server notification command if acceptance is uncertain. A new batch never overtakes an uncertain one. Previews are bounded observations, not instructions or proof of shipment. The existing task stream reports accepted assignment runs instead of duplicating them through watches.

Watches belong to one exact conversation epoch. Pause suspends delivery without discarding the baseline; resume catches up. A reset or coordinator replacement cannot inherit or write through the old watch owner. Unwatch-all removes saved watches and pending batches; a notification already accepted by the backend may still finish. Watching grants no task execution or approval authority.

`tot_thread_organize` supports title changes, pinning, snoozing, settling, archiving and unread markers. It changes no branch, folder, execution or task outcome. Mutations verify the current live source, selected access mode and actual Plan mode. Active runs and pending questions cannot be hidden by archive, settle or snooze. Stable client request IDs identify retries.

## Caller reads and workspace instructions

Tot adapts the active-caller read approach from [upstream PR #33295](https://github.com/pingdotgg/t3code/pull/33295), read at `525b86bd8fed8835c5923f3af594e0f1827da7da`. Capability and live-caller checks load the thread and active runs, using the existing status index instead of scanning all historical runs. Reads of delegated results still request their task/transfer ownership explicitly. Permission and provider-session checks remain in place. This is a scoped adaptation, not the complete newer upstream MCP implementation.

Workspace AGENTS.md and CLAUDE.md refreshes replace only Tot's marked compatibility hint. Existing user text, headings and whitespace remain outside that section. The previous generated hint migrates without duplicating it. Incomplete or duplicated markers leave the file unchanged and report the issue. Concurrent refreshes use separate temporary files. Native application instructions remain a separate generated artifact.

## Remaining adaptation work

- Pair Tot hosts for host-owned cross-machine project/thread operations. Use Tot's supported pairing grants, explicit host identity, fixed operations and revocation; keep browser credentials in their current owner until a supported host grant exists. Do not route new work into the separate T3 app.
- Route cross-host launches and follow-ups through canonical task contracts and durable receipts, with automatic watches established before execution can finish.
- Add Home-style pending-request inspection and answers while retaining Tot's selected access mode, task limits and user-only secret handling.
- Hold former coordinator queues after revoking their grant when adding a new reset/disable lifecycle. The current pause path already requires an idle conversation with no accepted unfinished work.
- Further bound delegated-task ownership/result reads using exact task IDs, without replacing Tot's host coordination with renderer state.

These remaining items are part of the requested Home adaptation; the host-watch change alone does not complete that request. No installation or restart is part of this development work.
