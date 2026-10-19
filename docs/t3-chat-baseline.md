# T3 chat baseline

Tot Code is a separate T3 instance with Tot's project-lead harness and companion
shell. The regular T3 Code app remains the user's project environment, reached
through its supported MCP connection. Neither instance borrows the other's
thread IDs or server authorization.

Backend and web source are pinned together at
`16918b57d6754d6f145e9b6367c825aa31a740da` in
`vendor/tot-chat/SOURCE.json`. The archives, patches and resulting immutable
packages have recorded digests. No source upgrade is part of this correction.

## Source trace

| Behavior | Upstream source | Tot boundary |
| --- | --- | --- |
| Composer, optimistic echo, sending, queue/steering, attachments and errors | `apps/web/src/components/ChatView.tsx` and `components/chat/ChatComposer.tsx` | Run the actual client. Browser commands and uploads pass unchanged to Tot's isolated native backend. The harness observes accepted native inputs without dispatching another copy. |
| Streaming, chronological rows, working time and scrolling | `MessagesTimeline.tsx`, native thread projection and timeline anchoring | Run the matching native subscription, projection, Markdown and list components; no Tot typewriter or work-group transcript projection in this path. |
| Provider models and options | Native provider picker and `thread.model-selection.set` | Keep the exact selected instance/model/options. Observe native changes for durable Tot state. Existing supported provider-settings synchronization remains; redacted remote secrets cannot be copied. |
| Provider tools and policy | Native Codex/Claude/ACP adapters and shared runtime instructions | Preserve native tools and the selected runtime policy. Append bounded Tot identity to native context. The project-lead instructions direct project implementation to regular T3 workers. |
| Regular T3 project and thread operations | Connected instance's actual `tools/list` and `tools/call` | Forward advertised schemas and calls; inherit exact caller model/options on external launches lacking a bound caller. Preserve source/run checks, acceptance uncertainty, original assignment ownership and worker grant ceilings. Tools requiring an agent bound inside regular T3 still require that native context. |
| Memory, goals and outcome evidence | Existing Tot harness | Durable state remains separate from T3-owned execution state. Native turn completion does not establish project delivery. |
| PR/shipment cards | Tot `PullRequestCard` and `ReleaseCard` | Add cards after their native assistant message. Use actual T3 PR references and existing verified shipment receipts. `tot_show_results` can display recorded cards again. |
| Companion and theme | Existing Tot shell/preferences | Keep the centered Tot and localized blur. Share Tot's existing color tokens with the client so chat, composer, sidebar and work area use one palette. |
| Workbench references | Native composer's draft store and editor handle | Insert requested file/goal references into the actual native draft. Preserve attachments; never submit through the bridge. |
| Browser authorization | Native CLI pairing and `/api/auth/browser-session` | Exchange a one-use standard browser grant. Keep native cookies HttpOnly and bind transport access to the authorized Tot device, environment and expiry; revoke its sockets when device access ends. |

## Evidence and remaining boundaries

The saved failed project launch was rejected before intake because it omitted
`modelSelection` and the project had no default. The previous retry guard treated
that known rejection as uncertain. The exact pre-intake error is now classified
as nonacceptance; external native launches inherit the existing selected model
and options without silently changing them.

A passive replay of one existing reply contained four public message updates
of 62, 140, 238 and 238 characters over about 0.87 seconds. That establishes that
the backend emitted incremental text; it does not measure model startup or prove
a before/after generation speedup. No test message was sent into the user's
conversation. The old client grouped messages by work ID, which could place a
final answer above a later steering message. The native timeline owns ordering.

The embedded native client requires the authorized Tot service's same-origin
address. Older installations without an activated native package, read-only
clients, and a separately hosted client pointing at a different machine origin
retain the compatible existing surface. This migration does not claim those
fallbacks are native or that every regular T3 tool works without its required
in-instance caller. Native browser/desktop integrations also retain their own
host prerequisites.

Local builds and read-only browser inspection do not establish a live provider
run or shipment. Keep release and deployment authorization separate.

## Current client/harness refinements

The backend's `src/provider/instructions.js` was already the authoritative Tot identity source. `src/chat/session-instructions.js` now generates the provider compatibility files and native instruction payload from it, using atomic file replacement. Codex receives developer/application context, Claude appends the shared runtime context, and Cursor/Grok use the common ACP runtime-instruction channel. Provider policy and project-worker instruction files stay native. The compatibility files are generated artifacts, not independent prompts. User guidance remains durable, with refreshes at idle boundaries.

Steering, originating-window association, exact worker ownership, stop/permission gates, acceptance receipts and result verification are code paths, not formatting instructions. A concise developer-brief compiler links accepted feedback IDs before the native project tool dispatch. Formatting rules guide generation and retain native code-block copy controls and verified result cards; no response rewriting pass is applied.

The top-right project change inventory reads authorized local project checkouts and omits zero/zero line totals. It does not aggregate every registered worktree or remote checkout. Worker Files, Changes and Changelog retain their workspace selector. Terminal availability still depends on the selected runtime/workspace; the neutral Tot coordinator terminal is not presented as a regular project worker terminal.

Native visualization verification uses `node scripts/verify-native-visual.mjs` after building the pinned backend. It invokes the real native `html_preview` and `html_render` registrations against an isolated caller/test store, verifies the Codex/Claude reference parser, and saves the prepared HTML and reference in a temporary directory. It never adds a message to the live Tot thread. The published sample was also mounted in T3's actual `HtmlRenderDocument`, clicked on desktop and at 390 px, and reloaded successfully with its sandbox intact. This is a controlled producer/renderer check, not a live model-provider generation test. Formatting acceptance cases are checked against the backend policy; provider compliance with every wording remains a live-use check.
