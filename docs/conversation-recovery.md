# Conversation continuity and recovery

Tot's visible conversation includes signed worker and persona outcomes that do not originate in the foreground model's native session. New turns and steering messages include a bounded, dated set of these reports (latest 12, at most 9,000 report characters). They are context, not new requests or extra authority. Ordinary T3 threads are unaffected. Progress-only persona deliveries are excluded from this context.

Persona progress is relayed while a run is active. A completed outcome uses the last assistant reply, instead of concatenating the initial acknowledgement with the final answer. Persona sends retain deterministic identities across uncertain acknowledgements and carry image attachments. Scheduled occurrences retain their scheduling request's device source; known routes survive expiration of request records. An explicit disconnected or different-device binding never falls back to another computer. Missing bindings explain how to bind the desired device; site login is requested only when observed.

## Codex stream recovery

The audited long foreground waits coincided with `responseStreamDisconnected`, including broken pipes and WebSocket closures. Tot's uncustomized, isolated main/background Codex runtime uses an HTTP-only OpenAI provider alias. It retains OpenAI authentication and the selected model. Custom launch arguments, provider routes, endpoints and existing local configuration are preserved. Personas and project execution keep their normal provider configuration.

Codex validates a saved thread's provider against the process default before applying per-thread resume options. Merely passing HTTP settings on resume fails after restart. Tot therefore uses the same HTTP identity at process startup. At the next idle resume boundary, an existing OpenAI history is copied with native `thread/fork`; no model turn is started by the migration. The app conversation/provider-thread identity remains stable and its native history reference is updated. The source history is retained. Active threads and retained background work are not migrated.

The supported provider transport option is described in [OpenAI's configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference). The implementation was compared with the read-only `t3-tot-checker` Orchestrator V2 adapter and image/upload paths; it does not change that application or its external execution references.

## Focused acceptance

- `node --test test/personas.test.ts test/chat-attachment-upload.test.ts test/image-preparation.test.ts test/provider-recovery-presentation.test.ts test/background-activity.test.ts test/instruction-bound.test.ts`
- Device-routing and persona-routine regression cases in `tot-native-orchestration.test.ts` and `routines.test.ts`.
- Backend tests for bounded detached outcome reads in SQLite and memory, context provenance/bounds, transport selection and native idle-history migration.
- `TOT_CODEX_TEST_BINARY=/absolute/path/to/codex node scripts/verify-codex-http-continuity.mjs`: temporary home, loopback fixture, no user credentials. Verified with Codex 0.167.0: migrate across process boundaries, resume after another restart, two requested turns retained, two HTTP requests, zero WebSocket upgrades.
- Isolated browser fixtures: Work Area toggle at identical x/y positions in open/closed states for web and simulated Mac chrome; a composer image reaches Fantasy Manager with no foreground model dispatch.

These checks do not measure production latency or replace a physical Mac/device check. Source changes and merging do not install, activate or restart Tot.
