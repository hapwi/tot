> Backend source follow-up: Tot now owns and builds `backend/` directly. Its T3 lineage and MIT attribution remain in `backend/UPSTREAM.json` and `backend/LICENSE`. Archive-and-patch descriptions below record the earlier client migration, not the current build process. `t3-tot-checker` is read-only reference material.

# Tot-owned chat client

Status: implementation authorized by the user on 2026-10-21; direct client and packaging cutover implemented in source. Installation, activation and release remain separate actions under the repository's authority rules.

## Product and scope

Tot is a separate app running alongside normal T3 Code. Its existing Grok-bot-style conversation, companion, Settings, agents and work area are the experience to keep. T3's open-source code is a reference and reusable foundation for making Tot equally responsive and reliable.

Tot Chat talks to Tot's backend for the coordinator conversation. When the coordinator does project work, it uses the existing MCP connection to normal T3 Code. That division stays intact. The immediate change is to render chat inside Tot's own React application, replacing the framed client without changing how conversation or project execution works.

This is not a full T3 application fork or an upstream upgrade. Bring across only the source needed for Tot's chat behavior, with MIT attribution and its exact source revision. Preserve the current backend while measuring whether its startup or configuration needs a focused correction.

## Starting implementation and evidence

- `web/src/components/native-conversation.tsx` loads `/code/<environment>/<thread>` in an iframe. It exchanges messages with the embedded client, inspects its document and portals Tot work-area content into it.
- `scripts/tot-web-build.ts` extracts the pinned source archives, applies patches and builds a second web application. Its output is packaged and served separately from Tot's Vite application.
- `src/chat/web-client.ts` supplies authenticated HTTP/WebSocket forwarding and browser-session binding. The frame can go; this security boundary still has a purpose.
- `scripts/tot-chat-build.ts` builds Tot's backend from pinned T3 server source plus Tot's patches, producing `tot-chat-runtime`. `src/chat/runtime.ts` installs/manages that backend. Tot already owns its lifecycle, instructions and separate durable state; the backend source is currently maintained as archives and patches rather than ordinary editable source.
- `src/chat/t3-client.ts` and `src/shared/chat-contracts.ts` describe the backend's orchestration-v2 RPC transport. `src/chat/coordinator.ts` already consumes its sequenced thread stream and observes native command acceptance for Tot's harness.
- A read-only status request to the running host on 2026-10-21 returned HTTP 200 in about 83 ms: the chat runtime was authorized and streaming, the conversation was idle, and there was no saved connection error. Enabled Codex, Claude, Cursor and Grok entries reported ready/authenticated. This is a warm status observation, not a cold-start benchmark or a new provider-turn test.

The second application adds a separate boot and render path. Source inspection establishes that architecture; it does not establish how much of the observed delay comes from asset transfer, session bootstrap, backend projection or rendering. Do not promise that removing the frame alone fixes every performance issue.

## Ownership and boundaries

- Tot owns one UI application, its chat backend, coordinator identity, preferences, memory, goals, evidence and recovery behavior.
- Tot's backend also owns its task records: goals, priorities, assignment status, blockers and completion evidence. Normal T3 worker threads/runs are execution references attached to those Tot tasks, not the task-management authority.
- Tot's backend remains authoritative for conversation, accepted commands, run/turn identity, model selection and pending requests. Its use of T3 source is implementation lineage, not a connection to the user's normal T3 server.
- Normal T3 Code retains project workers, their workspaces, permissions and execution state. Tot continues calling its supported MCP tools under the existing grant.
- All authorized devices connect to the same Tot host and conversation. Tailscale transports that connection; device approval/revocation remains separate from the normal-T3 MCP grant and provider login.
- Keep backend/provider sessions, databases, source pins and accepted work identities unchanged during the client replacement. No reset, re-pairing or conversation migration should be needed for an existing authorized client.

## Source to reuse

Use the matching pinned revision `16918b57d6754d6f145e9b6367c825aa31a740da` from `backend/UPSTREAM.json` first. The adjacent upstream checkout may explain newer techniques, but its HEAD is not the contract for Tot's current backend.

Port focused, editable modules into Tot's source, retaining provenance and license notices:

- `packages/client-runtime/src/state/orchestrationV2Projection.ts` and the corresponding subscription behavior in `state/orchestration.ts`: projection updates, sequence handling, bounded snapshots and recovery. Adapt the necessary logic to Tot's state ownership without importing the entire upstream application/Effect graph.
- `packages/shared/src/orchestrationV2Timeline.ts`, `apps/web/src/lib/orchestrationV2Timeline.ts` and `components/chat/MessagesTimeline.tsx`: native timeline order, visible turn items, compact activity, history loading and scroll anchoring. Preserve chronological facts and steering messages instead of reconstructing the transcript from Tot assignment groups.
- `components/chat/ChatComposer.tsx` and focused `ChatView.tsx` behavior: draft editing, optimistic messages, submission, queue/steering, attachments, stop controls and failure recovery. Do not copy the whole `ChatView` and its unrelated application dependencies.
- Message/Markdown and published-HTML rendering reachable from those components: code copy, images, attachment expansion and the existing visual sandbox. Carry Tot's existing result cards and task references across as normal React children.

Inspect the dependency closure of each port before copying it. Reuse Tot's components where they meet the same behavior. Do not add upstream routing, project management, provider administration or desktop infrastructure merely because a chat component imports it.

## Direct conversation contract

Keep the existing authenticated same-origin backend transport. Replace the iframe's boot with a Tot-owned browser client for that transport; do not send raw host credentials to browser JavaScript.

1. Bootstrap the authorized Tot device and exact conversation/environment identity once. Retain the HttpOnly browser session, origin checks, expiry and socket closure on revocation. Remove the requirement for a separate web-client artifact only when Tot's replacement client is available.
2. Read and subscribe using the pinned `orchestration.getThreadProjection` / `orchestration.subscribeThread` semantics. Match upstream snapshot/cursor ordering, bounded history, compact items and completion handling. Verify that no event is lost between initial projection and subscription. Recover sequence gaps through the supported snapshot/replay path.
3. Maintain one canonical browser projection for the displayed conversation. Tot's existing service subscription still serves harness duties; it must not become a second browser transcript or a second command sender. Existing shell metadata/SSE remains for preferences and work summaries.
4. Submit once through `orchestration.dispatchCommand`, preserving command/message identities, exact provider/model/options and runtime policy. Optimistic messages reconcile to accepted native IDs. An uncertain acknowledgement retains the draft and IDs for reconciliation; it never triggers an automatic resend.
5. Keep accepted-input observation and `/api/chat/input-client` association so worker results open in the originating window. A UI remount must not create another assignment, provider turn or worker.
6. Preserve native pending-input/approval identities and response schemas, stop confirmation and queue/steering behavior. Ordinary conversation remains conversation; only accepted project work becomes an assignment.
7. Retain supported attachment uploads, persistent drafts/prompt stash, native HTML artifact authorization/sandboxing, proof attachments and verified PR/release cards. Audit the web-specific Tot patches for these behaviors before deleting them.

The first transport PR must settle the exact snapshot/resubscription and cancellation behavior against the pinned server schemas. The names above identify existing APIs, not a new simplified protocol.

## Loading and controls

Keep one React tree and one theme/layout owner. Bootstrap the conversation alongside shell startup rather than waiting for a child page to load. Keep the shell and available conversation visible during reconnects; use a stable, explicit loading/error state where history is unavailable. Settings retain their shared cache and mounted pages.

The composer stays centered and available with the work area open. Work-area tabs, file-reference insertion, native desktop preview integration and pending inputs become direct React/state interactions. Preserve the existing capabilities and desktop bridge; replacing the frame must not remove the right panel.

Make the scroll-to-end control a compact downward-arrow button with an accessible label and adequate touch target. Show it only when the reader is away from the latest content, and preserve their position while reading older replies. Give the expand/panel controls the same outlined treatment, spacing and active states as adjacent Tot header controls. Verify mobile keyboard and safe-area behavior on the affected chat surface.

## PR order and acceptance

### 1. Startup evidence and direct transport

Measure the current startup path before edits: shell ready, browser-session ready, socket connected, first projection and first visible message/composer. Compare warm and uncached loads on the same host/device/network with T3's actual client as a reference where accessible. Separate backend request time from browser download/boot/render time. Record any unavailable comparison rather than inventing one.

Add the Tot-owned transport and projection store behind an internal development switch. Keep the existing frame as the default during construction. Verify with isolated fixtures that sequenced replay, bounded snapshots, reconnect gaps and duplicate events converge to the same projection. No live provider request is needed for these checks.

### 2. Complete Tot chat surface

Port the focused timeline, message/activity rendering and composer behavior. Connect drafts, attachments, model/options, pending requests, stop/queue/steering and native command acceptance. Integrate Tot's work area and result cards directly. Include the scroll-to-end and expand-control fixes here.

Use targeted checks for the acceptance risks: chronological user/assistant/tool facts; optimistic-to-accepted reconciliation; uncertain send without replay; queued/steered input; draft/attachment retention; pending-request answers; published visual sandbox; originating-window result routing. Inspect the affected desktop and narrow/mobile chat, including reading older history while new output arrives. Use an isolated test conversation for any real send, never add benchmark turns to the user's ongoing conversation without authorization.

### 3. Cut over and remove the imported web client

Switch to Tot's chat surface after the preceding behavior is complete. Preserve the existing conversation and backend. Remove the chat iframe, cross-frame messages, document observers and portal slots; replace shared work-area hooks only where their consumers have moved.

Retire `scripts/tot-web-build.ts`, the `chat:web:*` commands, web-only vendor additions/patch hunks, `/code` client assets and web-artifact activation requirements. Update desktop/host packaging, build provenance, native typecheck wiring and CI consumers together. Keep the backend archive, its patches and generated protocol contracts; split mixed server/web patches before removing web portions. Do not delete the authenticated `/ws`, upload or artifact routes just because they previously served an iframe.

Existing separately hosted/read-only clients and older packaged desktops have distinct compatibility paths. Verify their behavior before removing a fallback or an old route; preserve a bounded compatibility path where needed. Handle old `/code` entry links without booting another app. Keep published HTML's intentional sandboxed iframe; only the whole chat-app frame is removed.

Re-run startup measurements under matching conditions. Acceptance is one Tot UI boot with no child chat application, retained conversation/drafts, working cross-device auth/revocation, preserved chat/work-area behavior and an inspectable before/after timing breakdown. Run only the focused checks for changed behavior plus packaging checks required by the repository. Release/installation requires separate authorization.

## Backend follow-up decision

Keep the working Tot backend while replacing the client. If measurements show slow backend bootstrap/projection or a configuration error, fix that demonstrated issue in a focused PR. Do not substitute a different provider runtime or rename internal identifiers as a performance fix.

The archive-and-patch backend build is a real source-maintenance choice, separate from the framed UI. If Tot needs its reused backend code checked in as ordinary editable source too, plan that explicitly after mapping the server/provider dependency closure and state compatibility. It can retain T3's proven engine while becoming easier to maintain as Tot code. This client plan neither requires that larger move nor declares the current backend architecture permanently settled.

## Implementation evidence

The first implementation adds Tot-owned orchestration-v2 browser RPC, sequenced thread state and focused projection/visibility code ported from the matching T3 source with its MIT license. The existing frame remains the active UI while the replacement surface is built. Seven isolated checks cover snapshot/replay, chronological steering, duplicate events, bounded restoration, rollback visibility, lost mutation acknowledgements, reconnect cursors and cancellation. The new modules and checks pass a focused TypeScript check.

Read-only inspection of the existing dev UI after restarting its stopped Vite process measured one uncached load at approximately 1.87 s to the shell and 5.26 s to the embedded composer, then a warm reload at 0.47 s / 1.30 s. These are individual development observations, not production benchmarks. There was no separately authorized normal-T3 browser comparison. A separate probe of the new direct connection reached a synchronized snapshot in 194 ms after authorization/bootstrap and module loading, with 126 visible entries and older history available. That probe establishes real protocol compatibility; its timing excludes UI boot and cannot be compared as a full-app speedup. No conversation message or project task was created.

The `t3-tot-checker` checkout was also consulted for current subscription and composer structure. Its newer HEAD is a reference; the implemented wire contract remains pinned to Tot's running backend.

The second implementation adds a direct React timeline, lazy native activity/output details, an exact-ID composer and queue controls, approvals, attachment upload, published HTML themes/resize/expansion, task references, originating-window link recovery, result cards and shared prompt stash. The surface was first delivered behind `?chat-client=tot` and then became the default in the packaging cutover. Drafts are scoped by environment/conversation, imported once from the old native store, and retained when bytes or acceptance are unavailable. Acknowledged optimistic messages cannot overwrite another pending receipt. Browser inspection found equal composer margins at 1280, 500 and 390 pixels, with no whole-chat iframe or page errors. Focused checks cover durable acceptance, draft import, history merge, visual envelopes and stash synchronization. Targeted compilation reports existing backend/desktop import errors outside the new chat modules; it is not a clean full-project typecheck.

The cutover removes the whole-chat iframe, cross-frame messages, document observers, work-area portals, web-client patch/archive/build and second application assets. Desktop and host packaging now use Tot’s one Vite output, with ported MIT source attribution. Authenticated HTTP/WebSocket, attachment and published-visual routes remain. Old `/code` conversation bookmarks return to Tot; retired chunks stay 404. Desktop clients compare the one UI entry with the chosen host and fall back to its interface when versions differ; older installed clients retain their existing mismatch fallback. The server/backend source pin, provider sessions, conversation state, normal-T3 worker MCP and Tot-owned task store remain separate from this client cutover.

A read-only default-client probe measured one uncached dev load at 2.12 s to both composer and messages, and a warm load at 0.43 s to the composer / 0.61 s to messages, compared with the earlier embedded-composer observations of 5.26 s / 1.30 s. These remain individual dev observations on the same host, not production benchmarks. The probe verified draft retention through reload, visible composer with the work area expanded/restored, old-history loading, equal desktop/mobile margins, zero `/code` requests, zero dispatched chat commands and no page errors. An isolated transport check also verified cookie enforcement and device revocation. No live provider turn or physical mobile keyboard test was performed.

## Activation boundary

The user has approved starting the migration. Preserve existing gates for installed-host activation and deployment; merging source changes does not install them. Settings PR #43 is independent and has already merged after both packaging checks passed.
