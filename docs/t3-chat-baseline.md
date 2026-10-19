# T3 chat baseline

Tot is a T3 wrapper with a project-lead harness. Core provider configuration,
model selection, threads, message dispatch, steering, attachments, streamed
activity, stopping and errors follow T3. Tot adds identity, durable project
knowledge, goal ownership and worker coordination. Those additions must not
become an alternative chat runtime or require another provider setup.

The backend is the pinned T3 source in `vendor/tot-chat/SOURCE.json`, commit
`16918b57d6754d6f145e9b6367c825aa31a740da`, with reviewable harness patches.
The current local T3 source used for the client comparison is commit
`1451e7cb2`. The application is not a wholesale copy of T3's web client.

## Source trace

| Behavior | T3 source | Tot boundary |
| --- | --- | --- |
| Provider instances, custom models, authentication status | `apps/server/src/serverSettings.ts`, `packages/contracts/src/server.ts` | Read connected T3's public `server.getConfig`; apply exact non-secret instances through the fork's native `server.updateSettings`. Keep provider CLI homes/logins. Refresh at startup and model-picker open. Changes wait for idle. Redacted secrets are not transferable through this interface. |
| Model selection | `packages/contracts/src/orchestrationV2.ts`, `apps/web/src/components/chat/ProviderModelPicker.tsx` | Use the native catalog and `thread.model-selection.set`, preserving exact instance, model and options. No fallback model. |
| Submit, queue and steer | `apps/web/src/components/ChatView.tsx`, `packages/contracts/src/orchestrationV2.ts` | Native `message.dispatch` with `start_immediately`, `queue_after_active` for worker notifications, and native steering for active user follow-ups. Tot keeps ownership/idempotency receipts. |
| Live thread and reconnect | `orchestration.subscribeThread` and its native snapshot/events | Pass public in-flight run/reply/activity frames to the browser before Tot's durable projection. Hydration makes the live thread authoritative for activity; older saved state cannot revive a completed run. |
| Working timer | `orchestrationV2RunWorkStartedAt` in `packages/contracts/src/orchestrationV2.ts` | `workStartedAt ?? startedAt ?? requestedAt` from the native run, never the saved Tot request's creation time. |
| Timeline anchoring | `apps/web/src/components/chat/timelineScrollAnchoring.ts`, `ChatView.tsx`, `MessagesTimeline.tsx` | Use LegendList end-follow on actual content, preserving manual scroll position. Do not reserve a viewport or force a new user message to the top. Working is a separate compact row without a divider; the composer owns submission feedback. |
| Stop, permission and error state | Native run/runtime-request projection and dispatch commands | Tot retains exact source identities and blocking gates. A disconnected or uncertain submission is not silently retried. |
| Attachments and replies | Native attachment upload and message dispatch | Existing native uploads and persistent Tot attachment/reply identities remain; this alignment does not replace them. |
| Message presentation | `MessagesTimeline.tsx`, `ChatMarkdown.tsx`, `ComposerPrimaryActions.tsx`, `apps/web/src/index.css` | Use T3's 46rem chat column, neutral 80% user bubbles, inline assistant Markdown, copy/timestamp metadata and separate working row. Remove per-update Reply links/chips and the floating companion over messages. |
| Application identity | `packages/provider-core/src/server/runtimeInstructions.ts` and native adapters | The fork supplies the bounded Tot identity through the existing shared application runtime context. Native provider base policies and authentication remain intact. |
| Provider accounts and status | `ProviderHostLive.ts`, `ProviderCredentialStore.ts`, `subscribeServerConfig` | Verify the connected source's on-disk environment identity before sharing its native persistent provider-account binding on the same host. Do not copy tokens. Only the provider-credential interface uses that binding; server authorization remains Tot-owned. Subscribe to native status changes rather than retaining a startup snapshot. |

## Corrections from this investigation

- Tot's durable projection delayed visible run acknowledgement; chat frames now
  bypass it while Tot-specific work state persists separately.
- A saved-session fallback could keep Working and Stop active after the native
  run ended. The hydrated live thread now owns those activity controls.
- The timer used request creation time, producing unrelated elapsed durations.
- The turn-anchor adaptation reserved a viewport while running, moving short
  replies above a large blank area. Remove the reservation and forced top scroll;
  follow the content end during streaming as well as after completion.
- The fork's local provider settings disabled Cursor/Grok even when connected T3
  reported them ready. Provider configuration now originates from connected T3.
- Original-run-only worker reads hid later activity after a provider switch.
  The accepted thread can now be read across runs, with the accepted run retained
  as the ownership anchor and completion evidence still assessed separately.

The public settings interface redacts stored secrets. It cannot transfer those
credentials, and Tot must not substitute an empty value or claim readiness when
the required authentication is unavailable. Same-host persistent provider accounts
can instead use T3's own credential binding after verifying its environment ID;
remote credential files are never fetched. A full replacement with T3's web
client is a larger migration; these changes do not claim every T3 UI feature is
present in Tot.
