# Home capabilities in Tot

The implementation reference is [T3 Home PR #15975](https://github.com/pingdotgg/t3code/pull/15975), read at `b5d05a6ebf3c0b99a097f2a197983cb1203669c6`. Its MIT-licensed watch and routing design informs Tot's implementation. Tot keeps its own persistent host, conversation, task ownership and backend. It does not add a second Home chat or require a desktop renderer to broker background work.

## Existing foundation

Tot already owns project registrations, model-selectable native project launches, related worker messages, task controls, durable assignment receipts and automatic result/question delivery. Those assigned runs keep that delivery path. Existing external T3 references retain their original environment/thread/run identities.

## Host watches and organization

`tot_thread_watch` adds explicit watch, unwatch, watch-all and unwatch-all operations for visible project threads on the current or an explicitly paired Tot host. Existing history is a baseline. Subsequent completion, failure, interruption, question and approval transitions become reports. Private coordinator/persona threads and nested native children remain on their own delivery paths.

The host saves observations, per-thread enrollment sequences, the shell cursor, pending events and the exact in-flight batch. Reconnect resumes the cursor. Batches wait for an available conversation and retry the same server notification command if acceptance is uncertain. A new batch never overtakes an uncertain one. Previews are bounded observations, not instructions or proof of shipment. The existing task stream reports accepted assignment runs instead of duplicating them through watches.

Watches belong to one exact conversation epoch. Pause suspends delivery without discarding the baseline; resume catches up. A reset or coordinator replacement cannot inherit or write through the old watch owner. Unwatch-all removes saved watches and pending batches; a notification already accepted by the backend may still finish. Watching grants no task execution or approval authority.

`tot_thread_organize` supports title changes, pinning, snoozing, settling, archiving and unread markers. It changes no branch, folder, execution or task outcome. Mutations verify the current live source, selected access mode and actual Plan mode. Active runs and pending questions cannot be hidden by archive, settle or snooze. Stable client request IDs identify retries.

## Caller reads and workspace instructions

Tot adapts the active-caller read approach from [upstream PR #33295](https://github.com/pingdotgg/t3code/pull/33295), read at `525b86bd8fed8835c5923f3af594e0f1827da7da`. Capability and live-caller checks load the thread and active runs, using the existing status index instead of scanning all historical runs. Reads of delegated results still request their task/transfer ownership explicitly. Permission and provider-session checks remain in place. This is a scoped adaptation, not the complete newer upstream MCP implementation.

Workspace AGENTS.md and CLAUDE.md refreshes replace only Tot's marked compatibility hint. Existing user text, headings and whitespace remain outside that section. The previous generated hint migrates without duplicating it. Incomplete or duplicated markers leave the file unchanged and report the issue. Concurrent refreshes use separate temporary files. Native application instructions remain a separate generated artifact.

Delegated status and cancellation reads select exact task IDs in their owning thread. SQL looks up those IDs directly instead of loading every historical task prompt. Result transfers come from the child's indexed endpoints and still match the exact parent, child and run. Completion acknowledgement reads the parent's current active runs only when needed. Direct thread reads select task ownership only for child runs represented on the returned page, preserving the existing complete-result acknowledgement rules.

## Paired Tot hosts and ordinary questions

Settings → Host & devices → Linked Tot hosts pairs one host to another through Tot's existing invitation and device-grant flow. Create the invitation on the peer for the primary host's exact displayed address. Credentials remain in private host state; the desktop's existing saved-device credentials are not copied or replaced. Removal revokes the grant at the peer before dropping the local link.

`tot_hosts` lists the local host and saved peer identities. `tot_host_thread` provides a fixed set of project/thread reads, ordinary pending-question reads/answers and thread organization. Each call pins the peer instance and native environment; failed or changed identities never fall back to local operations. The receiver validates the current pairing grant and filters private coordinator workspaces. Read grants cannot write. Coordinator changes also check the actual access/Plan mode and the target thread's access ceiling.

Question answers require a fresh schema hash and a stable client request ID. Accepted answers retain their receipts after the question resolves. Uncertain answers are not sent a second time. Secret input remains user-only. Organization changes reuse stable native command IDs and do not hide active work or pending questions.

Overlapping mutations with the same actor, environment and client request ID share one in-flight operation before snapshot/question reads. Reusing that ID with different input is refused while the first operation runs. Each joined caller rechecks its own current grant and host identity before receiving the result; it cannot inherit another caller's authority. Accepted effects keep their original durable receipts even when a later host change prevents the response from being returned. Uncertain ordinary answers still require reconciliation instead of redispatch after restart.

`capabilities` lists the host's provider identities and actual readiness/sign-in state. Pass `providerId` and paginate to inspect its native model and option metadata. Provider homes, executable configuration, environment variables and credentials are excluded. A provider/host identity change invalidates the read; discovery selects or changes no model.

`requests` lists pending native requests on a visible project thread. `request` reads one exact approval and its fresh fingerprint. `respond` accepts an offered one-time decision with a stable client request ID. Acceptance requires Full access in the caller, a current control grant, an intact prompt and the original live run/response channel. Session-wide/permanent decisions are unavailable. Login requests direct the user to the owning Tot account controls without exposing a secret form. Uncertain responses retry the identical saved native command, even if the request has since resolved.

Fleet operations require the owned Tot backend connection to match its native environment. A retained external T3 connection cannot act as a fallback during startup or reconnection.

The link supports inspecting, managing and watching existing peer threads. It does not enable remote job launches, arbitrary RPC forwarding or execution controls. Those execution paths still need canonical task ownership and durable result routing before activation. Only isolated local test servers have exercised the link flow so far; no user's devices were paired or changed during development.

## Automatic peer watches

Pass a paired `hostId` to `tot_thread_watch`, or an unambiguous linked environment ID. Each peer has its own saved observations, cursor and report batches, even when peers reuse thread/run/environment IDs. Reports retain the peer's label and IDs but dispatch only into the primary Tot conversation. Assigned runs continue through their existing task-report path.

The serving host filters its native shell stream to visible project threads and sends bounded snapshot chunks. A receiver commits the snapshot only after all chunks and the matching end arrive. Disconnects retain the previous cursor. Reconnect and host restart reuse the original report payload/receipt; they do not reset the primary chat connection. Revocation closes the peer stream, and later callbacks from removed hosts or former conversation epochs cannot rearm delivery.

Unscoped `read` includes peer watch status. Unscoped `unwatch_all` clears local and paired-host watches; an explicit `hostId` limits it to one host. An older enrollment still awaiting its snapshot cannot undo a newer unwatch. Pause retains baselines and suspends reporting until the conversation resumes. Peer transport errors remain in watch status instead of blocking the composer.

The existing idle pause now revokes coordinator authority before sending exact native queue holds for the main and private coordination threads. Holds retain queued inputs/notifications, never resume execution and recover the same receipts after uncertain acceptance. Active private turns and accepted background work keep the existing idle boundary closed. This supplies the queue-hold primitive for a future reset/disable flow; it does not introduce a new conversation or discard history.

Settings exposes Pause Tot and Resume Tot for the existing conversation. Pausing retains the direct thread and draft instead of returning to model setup. Explicit resume confirms the holds first, restores the same coordinator grant, and releases each saved queue with its own native command receipt. Acceptance uncertainty stays on the resume operation without blocking ordinary chat. Confirmed native rejection stops automatic retry; a further explicit resume creates a new command after repair. Each pause cycle has a separate ID, so an older client, delayed hold response or resume receipt cannot change a newer pause. Older paused installations establish verified queue holds before resuming.

## Remaining adaptation work

The server-owned assignment reservation protocol now binds a paired actor, destination project/environment, primary task revision and exact source host/session/epoch/work/run to a preallocated thread ID. Retries and reopen reuse that identity. Unused reservations expire and cannot be rebound; live reservations are capped per actor/environment. Read/control grants, private-project filtering and response identity checks still apply. General host-control tools cannot invoke assignment preparation.

This is preparation metadata supplied by the primary, not evidence of an accepted worker run or an execution grant. It starts no native command, provider process or worktree. Canonical task routing still needs to verify the actual task revision/source before consuming the reservation, establish monitoring before launch and deliver accepted-run results. The peer descriptor continues to report `execution: false`.

The internal `PeerAssignments` preflight now verifies an actual canonical task, the prepared brief's accepted scope/feedback stamp, current native run and coordinator owner, task gates, absence of an existing live owner, exact peer grant and registered checkout. It reads native access/Plan state again after the reservation returns. Lost replies retain the same preparation identity without marking stale sources ready or replacing accepted work. Opaque brief references remain unchanged, including legacy local references; unstamped briefs must be prepared again for peer use.

The exact scope digest comes from accepted task inputs, ownership and feedback provenance. The numeric reservation revision counts accepted goal revisions, not the separate progress-update version, so recording ordinary goal progress does not invalidate the preparation. This remains an internal preflight; it is not advertised as an alternative model launch tool and is not yet connected to the execution path. Execution must revalidate the source/task and consume the verified reservation through canonical routing.

- Connect canonical preflight to cross-host launch/follow-up intake and accepted-run delivery, with monitoring established before execution can finish. Retain the exact host/instance as well as environment/thread/run; cloned environment IDs must never select a different peer.
- Finish any new conversation-reset flow using revoke-first queue holds while preserving the persistent conversation history and exact accepted task owners. Existing pause/resume controls retain the current conversation.

These remaining items are part of the requested Home adaptation; the host-watch change alone does not complete that request. No installation or restart is part of this development work.
