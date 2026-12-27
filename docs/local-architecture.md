# Local architecture

Tot has a [Blood host](blood-rune.md) and a Rune desktop. The host owns the
conversation, project catalog, provider connections, worker execution and
background jobs. A separate [iOS client](../apps/native) can connect to it.

## Ownership and continuity

An installed host keeps the main database and execution database under
`native/state`. The main store holds user preferences, knowledge, project
registrations and conversation state. The execution store tracks the events,
runs, attempts and decisions behind that state. The desktop supervisor binds
the pair to the installed instance. See [updates and recovery](app-host-lifecycle.md).

## Project assignment routing

The main chat can register or create a workspace and hand work to the
corresponding project lead. The lead delegates to workers and returns a
reviewed result. Accepted inputs and follow-ups keep their original identity.
Worker results are delivered after the current main reply. See
[project ownership](owned-projects.md) and [conversation recovery](conversation-recovery.md).

## Skills and local access

Tot maintains its own Hapstack copy and can use its bundled fallback offline.
Host tools operate on the selected environment. A remote project's path
does not give a paired client access to its files. Browser windows and
local input belong to the desktop that opened them.

## Chat and work presentation

Markdown images and videos render inline with expandable images. Local media is served only for assistant-published references, within connected project roots or supported local output directories, with realpath and size checks. The app has no arbitrary file-download API. Successful html_render tool input/output is captured through the supported timeline, retained in Tot's store, and displayed as an opaque sandboxed iframe with theme updates. The iframe cannot access Tot's DOM, cookies or API. This does not embed arbitrary MCP Apps, T3's entire native client, or remote provider filesystems. Native HTML pages already published before this capture support are not automatically backfilled.

Published visuals retain their attachment/tool/run/position identity as dedicated durable assistant entries, separate from prose. Response groups render them at full reply-column width outside message bubbles. Measured widths and runtime content-height messages fit responsive/interactive content, with native intentional height caps and a separate expanded view. External OAuth MCP exposes published reference metadata and tool input, but no supported attachment-read URL operation; Tot therefore reconstructs the self-contained published document from that supported input in its own sandbox rather than using T3 private asset endpoints. This is a deliberate adapter boundary, not full embedding of native MCP Apps or client-only navigation shortcuts.

Settings → Preferences offers detailed replies, progress updates and optional guidance. Those affect the coordinator's next-request instructions; they do not disable failures, blockers or real approvals. The sidebar uses shadcn's scroll-fade-y with a short reveal range so modest overflow is visibly faded.

### Clipboard, screenshot preparation and worker transcript correction

Clipboard images are staged before upload from both items and files, deduplicated within each paste, with accompanying text inserted at the caret. Upload failures retain the original File and preview for explicit retry; send failures retain ready attachments and text. Sending text/photos while work runs creates a separately owned durable request through the supported attachment send path; photos are not silently held while only the caption is sent. Ready drafts survive reload, accepted attachments remain associated with their stored message, and file cards remain distinct from square image previews inside the composer.

The supported T3 signed upload accepts exact raw image bytes up to 10 MiB, not multipart or base64 bodies. Tot's former 8 MiB ceiling was an unnecessary local rejection. Browser preparation follows T3's 2000-pixel longest-edge approach, preserving aspect and browser-decoded orientation, trying lossless PNG first for screenshots and then bounded WebP/JPEG encoding. Source preparation is bounded at 50 MiB / 64 megapixels. Claude targets leave additional base64 headroom; model/adapter support and accumulated request/context limits remain T3/provider decisions. Oversized animations are retained with an explicit error rather than silently flattened. Native HEIC decoding depends on the browser; no converter dependency was added.

The worker view adapts actual T3 `MessagesTimeline.logic` work grouping, `WorkGroupHeader`/`WorkGroupSection`, `V2LifecycleRow.SubagentTimelineLink` and `ProviderSubagentBar`, pinned at `13aa882c22d584de5388dfce3b3ca413387ba059`. Adjacent actions in a run collapse behind a summary, failures stay distinct, disclosure state survives virtualization/view navigation, and published HTML visuals retain their source position. First-page rendering and a bounded environment/thread cache avoid waiting for the entire history on open. This is a supported-MCP adaptation, not an embedded copy of T3's atom/Effect runtime or native WebSocket stream. MCP summaries do not expose every native attachment presentation field. A single compact composer-attached agent dock shares actual lifecycle identities with the top-right control, ordered by exact-run start time, with three rows by default and expand/collapse. Actual project favicon paths are served only within their discovered project roots; general work has a workspace identity without pretending it belongs to a repository.

Independent requests keep separate stored identities and outcomes. Ordered guidance is saved before remote delivery; retries retain the same identity. Short conversational turns can yield a known coordinator monitoring/result-assembly run while its project workers continue; unknown inline work and pending approvals are never interrupted automatically. Actual worker waiting/failure/completion changes wake concise model updates through a durable deduplicated outbox. This is bounded reconciliation, not simultaneous runs within one T3 thread.

Committed assistant updates remain stored separately but appear in one stable response group per request across runs. A final response event can move that same group to the latest position once; polling and token deltas cannot. Direct replies persist an exact assistant message ID, validate its authorized project/environment, and supply quoted historical context rather than new authority. Reply links jump to the original bubble without a diagnostic request panel. Routines is a read-only view of supported T3 schedules across authorized projects; Tot creates no second scheduler.

Mobile layout follows the visual viewport's resize/scroll events, safe-area edges and a single bottom inset, with 20px thread gutters and equal-height floating controls. The viewport includes T3's `interactive-widget=resizes-content` hint. At Pete's explicit request, maximum-scale/user-scalable metadata, pan-only touch-action and mobile Safari gesture guards request no page zoom. Mobile editable fields compute to at least 16px to avoid focus zoom; ordinary touchmove, scrolling and selection are not prevented. OS accessibility zoom and browser overrides cannot be guaranteed disabled by a web app. Chromium iPhone-size and synthetic visualViewport/gesture checks are not real iOS Safari verification.

## Client-bound work requests

The host associates work-area actions with the desktop session that sent the
request. Browser interaction belongs to that device. Worker runs keep their
project and checkout identities even if the user changes windows. A delivery
receipt belongs to one accepted request. Keep verification and publication
evidence attached to the corresponding run.

## Project Browser discovery and desktop locality

Browser uses the work area's selected project in its add action and launcher. Contextless opening keeps the project picker and manual address. Discovery runs only for an active pending page, on project/connection change or explicit refresh. Existing native tabs do not acquire discovery-driven navigation or reloads. Typing in the address field permanently disables automatic selection for that pending page. Explicit server preferences are separate from recent-page history, bounded to 32 project/root/environment scopes, and reused only among fresh verified candidates.

`GET /api/workbench/servers?projectId=...` returns `protocol: "tot-project-previews-v1"`, `instanceId`, `environmentId`, `projectId`, opaque `scopeKey`, `locality: "service-host"`, `servers`, `incomplete`, and optional `notice`/`unavailable`. Successful inspection includes `observedAt` and `expiresAt`, with a 10-second selection window. Each server contains `url`, `port`, `title`, `source: "project-process-http"`, `verified: "html"`, and `access: "service-host-loopback"`. These URLs identify the service host, never the remote viewing device.

Inspection retains the registered-root and connection-environment checks. It reads at most 1,000 `ss` listener lines, excludes Tot/T3 service ports and nested registered projects, and checks process CWD containment again after probing. At most 16 observed listeners receive HTTP GET `/` checks, with four workers, 800 milliseconds per check, 16 KiB response headers and 64 KiB streamed body limits. Redirects are not followed. Successful 2xx HTML content types identify pages; known non-HTML HTTP responses are excluded. Unknown, redirected or unsupported address/protocol listeners and inspection limits disable automatic selection but retain verified explicit choices. No common-port guesses, arbitrary destination probes or server lifecycle commands are used. Discovery misses servers whose CWD/permissions do not establish project ownership. HTTPS-only, authentication/redirect-only and non-loopback listeners can require a manual URL.

The native snapshot optionally advertises `previewHost: { instanceId, environmentId, locality: "service-host" | "remote" }` and capability `idempotentCreate`. Linux advertises service-host locality only for its existing exact loopback service connection. The renderer enables discovered loopback choices only with matching instance/environment and service-host locality. An older shell retains manual browsing and labels discovered host addresses unavailable until a normal launch loads the installed shell. A Mac shell connected to Linux must advertise `remote`, and must not relabel Linux loopback URLs as Mac localhost or substitute its service hostname. No forwarding, exposure or private URL mapping is provisioned here. A later remote adapter needs an already reachable explicitly authorized private preview URL and its own reachability evidence; until then, manual private URL entry is the supported honest state.

Pending user openings have a separate `creationKey`, unrelated to Tot's existing request-linked `requestId`. The shell retains in-flight/completed creation receipts for its lifetime and returns `creationKey` on the native tab. Repeated keys reuse the original tab and closed keys do not recreate it. The renderer retains pending intent across view eviction and interrupted-opening markers across renderer reloads. It creates an inactive blank tab before committing navigation, so address editing during creation can win without opening a discovered page. Closing/evicting an unresolved pending page closes any blank tab it owns. Browser guests retain their isolation and receive no bridge. This remains a manual desktop browser; T3's external MCP cannot register or automate these guests.

The project-browser assignment's production packaging and identity receipts live outside the checkout. They do not establish application behavior. Native main changes take effect on the next normal desktop launch; the current desktop process and profile are preserved. All 0.4 application acceptance remains with the user.
