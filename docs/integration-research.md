# Integration research handoff

Checked 2026-10-17. Research starting points, not a validated external Tot connection.

## Established from T3 documentation and the live tools

T3 exposes an authenticated MCP endpoint for provider discovery, delegated agent tasks, and thread management. Its model catalog includes provider instances and their current models/capabilities. Provider-session credentials are scoped and expire; they are not a permanent credential for a separate application. The live tool surface also includes project discovery, project-bound thread launching, persistent scheduling, and PR-watch wake-ups. Inspect the installed version when implementing; public docs and the live tool surface can differ.

Primary reference: https://github.com/pingdotgg/t3code/blob/main/docs/orchestration-v2/orchestrator-mcp-server.md

An existing external-client connector is useful prior art for supported connection and permission boundaries; it is not a dependency selected for Tot:
https://github.com/marcuscastelo/t3-connector

## Research required before choosing the integration

- How does a separately installed Tot obtain supported authorization and reconnect after restart?
- Should the coordinator run as a T3-managed provider session, and how does the separate Tot UI communicate with it?
- Which discovery operations establish installation, configuration, authentication readiness, and model availability without exposing secrets?
- How do task completion, follow-up messages, interruption, and recovery behave for each provider we support?
- What persists across model context resets versus T3/provider-session restarts?
- Can supported MCP and event interfaces provide the required behavior? Compare alternatives only where a concrete missing capability justifies them.

Use current primary documentation/source for T3 and the relevant provider. Do not assume installed software is authenticated, that all providers support the same lifecycle, or that one model context can hold every project forever.

## Product research boundary

The agreed product is Tot: a persistent head developer who reports to the user through one simple ongoing chat. Research should serve onboarding, reliable delegation, durable context, and follow-through. The earlier workflow-experiment and correction-graph concepts were rejected and are not part of this project.

## Validated implementation boundary (2026-10-17)

Installed environment: T3 Code `0.1.1-nightly.20261017.3238`, source commit `70d60e03a7a3`, Orchestrator protocol 2. Read the public descriptor at `/.well-known/t3/environment` and the installed server bundle; checked corresponding primary source. The existing local p3code checkout is older and was not treated as the installed contract.

### External authorization and transport

The installed version supports external MCP OAuth, beyond the provider-session authentication described in the original handoff. `/.well-known/oauth-authorization-server` advertises dynamic registration, authorization-code flow and PKCE S256. The official `/connect-agent` screen approves an external client, accepts a one-time pairing code if the browser has no suitable T3 session, and selects an access ceiling. Tot validates state, issuer and environment identity and stores only its own credential privately. Provider-session tokens are never read or reused. The installed MCP client session has a finite 30-day lifetime and no advertised refresh grant; reconnect explicitly on expiry/revocation. Do not infer permanent authorization.

A real connection initially failed because the client omitted MCP initialization. Implementing the MCP initialize handshake fixed discovery: Tot's own authorized external client read eight provider instances and twenty registered projects. `orchestrator_capabilities` supplies actual model IDs, availability and constraints; finding a local executable only establishes installation evidence. A ready catalog is not a live generation test for every advertised model.

The native external MCP credential is deliberately rejected by environment HTTP/WebSocket authentication. This is the concrete event gap that warranted comparing the connector's environment-token/WebSocket approach. Tot retains OAuth's permission ceiling and native MCP services rather than obtaining a broader token to work around it. It calls bounded `t3_thread_wait` and timeline reads while its work is active, and periodically reconciles waiting questions/approvals without model turns. It has no arbitrary workspace event subscription while idle. T3 remains responsible for delegated-worker completion delivery and parent wakes. A future supported MCP event feed or separately approved read-only event connection could remove metadata polling.

For remote clients on an authorized private network, any configured private HTTP entry point redirects to the configured HTTPS app origin. T3's OAuth page must also have a reachable HTTPS origin: localhost in a Mac browser refers to the Mac. The private preview uses Tailscale Serve, with one HTTPS app proxy and one HTTPS T3 proxy. No public Funnel or Internet deployment was enabled. Public origins are configuration, not hardcoded into repository sources. OAuth callbacks allow loopback HTTP or HTTPS; non-loopback HTTP callbacks are rejected by T3. Backend execution can continue using its already authorized loopback T3 connection.

### Coordinator, lifecycle and recovery

Tot uses a dedicated T3 coordinator thread for each project/provider/model selection, leaving the one visible conversation in Tot's SQLite store. `t3_thread_launch` takes project, model selection, workspace strategy and permission modes. Its external API has no separate arbitrary system-prompt field: Tot supplies stable role/tool/authority instructions as request context; T3 injects its own provider-session platform instructions. No separate model SDK/runtime is added.

There is no launch idempotency key. Tot persists a unique coordinator title and launch state before calling, retains returned thread/run IDs, and lists project threads after an uncertain response rather than blindly relaunching. `t3_thread_send` supports stable `clientRequestId`; T3 scopes that key to the caller credential namespace. Tot reconciles the real timeline for an assignment marker after response loss, and does not blindly resend across a credential change. `t3_thread_read` is paginated and supports text-offset recovery for long results. Steering uses native `t3_thread_send(mode: steer)`; cancellation uses `t3_thread_interrupt`. Provider policies still differ (for example ACP steering can interrupt/restart rather than native steer).

Tot's conversation, cumulative project knowledge, goals/assignments, outbound request markers and references are independent of T3's execution state. Relevant context is supplied to finite sessions, with no cross-project transcript injection. A changed model creates another coordinator binding, while the visible chat and project history remain. No direct writes to T3's private database.

### Hapstack loading

Bundled Hapstack `0.4.4` is pinned to `ce01cf03969010568112de944fb31d00da20246d`. Unmodified tracked skills/resources are vendored with LICENSE, CREDITS, README, UPSTREAM and its provider manifest. All relative Markdown links in the bundled skill tree resolve (201 files checked). The separate Hapstack repository is unchanged; no global installation, upgrade, settings rewrite or automation activation was performed.

T3 defers native discovery to the chosen provider. Codex/Claude native plugins and compatible project/provider skill discovery exist, but T3's external launch contract does not expose an arbitrary per-coordinator plugin-bundle parameter. Tot therefore prefers compatible existing discovery and explicitly points its coordinator to the bundled file paths otherwise. It reads only relevant guidance and creates compact outcome/scope/constraint/method/evidence briefs; it does not dump playbooks into every worker or require worker installations. Native discovery and local bundle access are distinct; no uniform native-loading guarantee is claimed for Codex, Claude, Grok and Cursor. Remote provider filesystems are not covered.

Hapstack is enabled by default with a per-Tot toggle. Project `.agent-workflow/hapstack.md` completely overrides global configuration. Tot preserves model-role preferences and user/repository authority. No second setup wizard, global preference mutation or extra worker authorization is implied.

### Primary sources

- [Orchestrator MCP server](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/docs/orchestration-v2/orchestrator-mcp-server.md)
- [External OAuth implementation](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/apps/server/src/auth/McpOAuth.ts)
- [MCP authentication and transport](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/apps/server/src/mcp/McpHttpServer.ts)
- [Client versus provider invocation scope](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/apps/server/src/mcp/McpInvocationContext.ts)
- [Environment authorization and finite MCP-client credentials](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/apps/server/src/auth/EnvironmentAuth.ts)
- [V2 schemas and lifecycle](https://github.com/pingdotgg/t3code/blob/70d60e03a7a3/packages/contracts/src/orchestrationV2.ts)
- [External connector prior art](https://github.com/marcuscastelo/t3-connector) (researched; not installed or adopted as a dependency)
- [Hapstack pinned source and loading/configuration guidance](https://github.com/hapwi/hapstack/tree/ce01cf03969010568112de944fb31d00da20246d)

### Checks completed for this build

- Live external OAuth authorization and catalog discovery succeeded using Tot's own credential.
- An isolated Tot instance launched one real supervised Codex coordinator in the Tot project and sent one harmless, tool-free bounded request. It returned `Tot is connected to T3.` The initial attempt exposed T3's `runLimit <= 50` constraint; after correcting it, reconciliation reused the existing coordinator rather than creating another one.
- Reopening the isolated SQLite store retained the same thread/run and exactly two conversation messages. Resuming after the initial failure performed one send and zero additional launches. The production app's model/project choice and conversation were left for the user to select in the app.
- The real overview read twenty projects with no T3 project-read errors. Two project roots could not report Git status; unknown is preserved. Counts are point-in-time metadata, not fixed values or proof of remote PR coverage.
- Browser inspection covered OAuth entry, onboarding/model choices, high-resolution artwork/settings, the actual completed chat, overview and a 390px mobile chat. The idle-overview callback was exercised with an advanced browser clock (not a real fifteen-minute wait); it read twenty live project rows. No horizontal overflow was observed on the checked desktop/mobile surfaces.
- Eight focused milestone tests pass. No general audit, full-suite validation, linter, type check or build ran. No worker delegation, provider-specific failure/approval flow, full engineering assignment or every-provider live generation was tested. Hapstack bundle references resolve; its workflow quality has not been independently evaluated in every provider.

The final progress reader retains a durable thread position and reads the current run's window, re-reading live items without fetching older coordinator history on every wait. Three focused persistence/retry checks passed again after that change. Browser checks also confirmed that an unsent draft survives manual overview navigation and that the Hapstack preference is saved in the isolated instance. Test-only servers were stopped and their copied Tot credential removed; the user's app remains running with its own authorization and no preselected main model.

## Workspace-wide shadcn revision

The user rejected mandatory single-project onboarding. The selection API now persists only the main provider/model with workspace scope. New coordinator bindings use T3's supported `scratch: true` launch so the coordinator has a neutral T3-owned workspace. Requests carry the full paginated authorized project inventory and explicitly labelled project knowledge. The coordinator must resolve the actual repository from the user's request; existing project-specific history/work is preserved. Uncertain scratch launches are reconciled across authorized project inventories instead of retried blindly. Project-memory blocks validate their IDs against the current authorized inventory.

Claude Opus 5.5 implemented the frontend replacement using React, Vite, Tailwind and real `@shadcn` registry components, including message, bubble, message-scroller, trace and input-group. No AI SDK or second agent runtime was added. Node serves the compiled dist/index.html, hashed static bundles/fonts and copied companion assets. Development requests proxy through Vite with the backend Origin header. Claude reported a successful production build and TypeScript check; no separate general review or routine full suite was performed.

Five focused backend checks passed for model-only setup, all-project context, scoped memory and retry/restart behavior. An isolated real T3 scratch coordinator received a tool-free request with no project selected and returned `Workspace-wide Tot is connected.` The main app's model selection was untouched. Browser inspection of the actual built app confirmed model-only onboarding, all authorized projects, the real completed workspace conversation, live overview and a 390px mobile chat with no horizontal overflow. Live unsaved color/style changes updated both the settings preview and sidebar immediately; motion was on and the actual animation transform changed over time. Closing the preview restored the saved appearance. OS reduced-motion behavior is implemented but was not visually emulated in this check.

New high-resolution transparent companion variants with integrated eyes are under public/assets/tot-*-eyes.png. Exact built-in imagegen prompts and filenames are in docs/tot-companion-prompts.json. The previous no-eye artwork is retained as source history but not used by the rebuilt UI.


## 2026-10-17 continuity and presentation correction

The live external catalog supports t3_thread_organize. Tot can archive its own idle coordinator and unarchive the same identity on the next request; an actively running coordinator may still appear in T3. Compatible provider/model/options/access bindings survive restart. Tot does not create a coordinator for every message. Native provider compaction remains T3-owned. App memory retrieval exposes exact stored history and scoped notes on demand, separately from live T3 state.

Current source was checked at T3 revision 2fae0f9841448e6edb93d0ebe4cbaf2d546bb38c. The worker view adapts [WorkLog](https://github.com/pingdotgg/t3code/blob/2fae0f9841448e6edb93d0ebe4cbaf2d546bb38c/apps/web/src/components/chat/WorkLog.tsx) and [ProviderSubagentBar](https://github.com/pingdotgg/t3code/blob/2fae0f9841448e6edb93d0ebe4cbaf2d546bb38c/apps/web/src/components/chat/ProviderSubagentBar.tsx). Native media handling distinguishes direct URLs from host filesystem assets: [markdownImages](https://github.com/pingdotgg/t3code/blob/2fae0f9841448e6edb93d0ebe4cbaf2d546bb38c/packages/client-runtime/src/markdownImages.ts). Tot uses assistant-published, scoped local media references and its own sandboxed document endpoint rather than private T3 database/assets access. The live external html_render schema supplies complete HTML and a published htmlRender reference; the activity reader exposes dynamic tool input/output. Tot retains those published documents, including local image inlining, without a second model runtime. External MCP has no authorized native asset download/WebSocket contract equivalent to the full T3 frontend; remote provider media and arbitrary MCP Apps are not claimed.

The production app was rebuilt locally; /api/overview?refresh=1 returned 20 projects and zero BBP PR links. The preserved settled:false query excludes historical merged links. /api/memory returned exact first message "hi", workspace Next.js/Vite+/Bun notes and project-scoped Cursor Origin facts. Stored facts were identified as records, not fresh host verification. Focused controlled checks cover changed response preferences, worker follow-through, history scope, media reference isolation and retained HTML artifacts. The isolated browser showed actual rendered local images, a sandboxed visualization and a visible 28px sidebar overflow fade. No synthetic acceptance messages were inserted into the user's production conversation.

### Product references, checked 2026-10-17

[The official Grok Bot changelog](https://x.ai/changelog/bot) lists v0.70.2 (October 11) as latest: interactive app cards, more reliable file/image delivery, quieter animated working presence and better continuity/error recovery are relevant experience benchmarks. Its October 2 entry adds proactive primary Bots; September 18 describes project Cloud Agents. [Grok Bot getting started](https://docs.x.ai/grok-bot/get-started) documents the shared computer and supported app experience. [OpenAI's dots announcement](https://openai.com/index/introducing-dots/) describes personalized ongoing agents; [ChatGPT release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) are the update source. These public product descriptions do not establish their private prompt, memory or runtime architecture. Tot's developer-focused direction is persistent project context, real T3 work ownership, choice of actual available models, compact activity and inspectable results. “Better” is a product objective, not a verified universal comparison or authorization to add unrelated features.

### Local upstream source reference

The upstream reference is `https://github.com/pingdotgg/t3code.git`, initially clean at `13aa882c22d584de5388dfce3b3ca413387ba059`. Read that source for subsequent parity work. `p3code` was a fork, not this reference. Sync stays outside this repository. It fetches main and merges fast-forward only. Wrong origin, branch, dirty work, or divergence is skipped. No reset, stash, force, hooks, app launch, dependency installation, or AI turn.

Current attachment adaptation uses local `ChatComposer.tsx` intake/count reservations; `composerAttachmentFiles.ts` MIME normalization; `imageCompression.ts` / `imageAttachmentSize.ts` dimension/byte preparation; `attachmentUploadQueue.ts` raw XHR progress, cancellation, readiness and retry; client-runtime attachment lifecycle; and MCP attachment handlers/AttachmentUpload for caller-owned signed bytes and discard. Tot keeps its existing photo API, local authorization and persistent message/work identities. Unlike T3's native atom/WebSocket client, browser-to-Tot progress describes that transfer; the draft stays pending until the signed T3 transfer also succeeds. Tot supports image attachments here, rather than claiming native support for every T3 generic file or editor-context chip. Item-only clipboard images and accompanying plain text are retained for the user's Mac paste case. Live signed upload and explicit discard are verified without starting a provider test turn; attached-message send/error/idempotency coverage uses the controlled T3 fixture.
