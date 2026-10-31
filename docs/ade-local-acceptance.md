# Local ADE acceptance case

Use an isolated demo repository, with no production services or external data. The first live acceptance run should exercise Tot's complete workflow, rather than a series of unrelated visual demonstrations.

## Request and integrated preview

1. Register the demo's own folder through Tot's supported project registration API.
2. Ask Tot to add a progress summary and an activity list to the demo page. Give the second request while the first is in progress.
3. Check that Tot retains both requests, uses the same project checkout, sequences overlapping writers and opens one preview containing both changes.
4. Check that the compact task pill names the actual outcome, uses a spinner while working and shows other states through icons. Tooltips and assistive labels retain the state wording.
5. Watch real browser actions: the agent cursor should move to its targets and show click feedback; scrolling should keep its position aligned. Human input must take priority.

Open each worker conversation and switch between them. Tot-owned threads should use the normal live chat timeline and cached history, without an activity-reader reload or five-second refresh delay. Agent messages should fold into a one-line preview, expand to their complete contents and offer source-conversation navigation. The work-area thread has no second composer. Click Reply on its message: the normal Tot composer must receive the correct task and quote, including when it floats over the browser. Opening history alone must not restart settled work. Drafts persist on switching, and checking an uncertain message receipt must not resend it.

## Approval and local delivery

6. Before approval, the work must remain reviewable without merging, installing or publishing it. A preview is not shipment.
7. After the user approves the demo, merge only its local branch into its local main and build the local artifact. Report that exact local delivery; do not claim verified production shipment or manufacture a GitHub release receipt for a repository without a remote.
8. Close completed contributors and remove only integrated, inactive temporary workspaces. Preserve active work, holds and unique files. The demo should finish with one main checkout and no temporary worktrees.
9. The task should report completion once and stop asking the user to review Tot's internal bookkeeping.

## Failure and recovery

Use the focused automated fixtures to inject a failed follow-up turn, reopen the database, and complete the exact accepted continuation. A promise such as opening the combined preview must survive acceptance, failure, interruption and restart. An old completion must not consume a newer promise or release a held task. Native child completions must carry the original promise to the final coordinator turn.

The code-path checks live in `test/chat-notifications.test.ts`, `test/tot-native-orchestration.test.ts`, `test/prepared-brief-dispatch.test.ts`, `test/shipment-settlement.test.ts` and the scoped native cleanup tests. They do not substitute for the live installed-app run above. Record that run's actual results separately, including anything not exercised.

Reopen a settled worker after refreshing Dev Tot. Its cached messages should appear while synchronization runs, and the saved cursor should resume without another full thread download. Task-detail and activity links should warm on pointer/focus and open from known metadata without waiting for a separate lookup. Check the Mac browser in the actual development window: available protected storage must allow page creation even if the legacy encryption API is unavailable. A genuine creation failure should preserve its actionable error and leave no empty reservation or automatic action replay.
