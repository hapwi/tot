# Shared browsing and specialists

Tot owns its chat backend, browser sessions and specialist profiles. It reuses T3 Code’s open-source browser/orchestration implementation inside that separate backend. It does not use the running regular T3 application's tabs. New project workers run in Tot’s own backend; regular T3 remains separate.

## Browser and remote devices

Each Tot Desktop instance renders Browser tabs locally in Electron. A Mac connected to a Linux backend opens Mac-local pages, uses Mac logins and treats localhost as the Mac. Linux Desktop uses its own local browser. The backend remains on the selected Tot host. Native pages accept clicks, scrolling and typing immediately; no streamed viewer, Take control button or viewer hand-back is involved in the desktop flow. Hidden native tabs retain independent 1280 × 800 desktop canvases (or their explicitly chosen device viewport), rather than inheriting a collapsed panel. Automation emulates DOM focus per tab without focusing the operating-system window. Screenshots and active streams temporarily composite the page behind the opaque app; release and reconnect clear those holds. Background popups remain in the background.

Desktop messages register the exact browser client identity exposed by the native shell. Tot, native project workers, personas and delegated children retain the browser device of their accepted request. A later window registration cannot redirect an earlier request to another instance. Old bindings without enough device provenance require a fresh request instead of being guessed as host-browser work. Missing registration or a disconnected device fails closed without choosing the host or another desktop. The server validates a browser client against the requesting device's grant. Cookies, passwords and passkeys are not copied between computers.

Browser tabs belong to the local Tot instance, independently of project registrations. Native project-worker browser calls use the same Tot router as the main conversation and personas, including legacy `preview_*` calls. Their accepted native dispatch receipt must identify one browser computer; unresolved, stopped, external or ambiguous ownership cannot borrow a host or another desktop’s browser. Native execution tools keep their original credential and permission checks.

Main Tot, project bots, workers, and personas wait briefly for the exact requesting device link when it is still arriving. Scheduled work uses the browser saved for the routine or its original request, even if the same conversation owns a tab on another desktop. An unregistered saved profile does not mean the site is signed out. Reconnect that exact Tot desktop or explicitly rebind the routine to the host's current browser for future runs.

`tot_browser_claim` takes a fresh local tab reference and transfers that existing page to one worker without navigation, login changes or foreground activation. An active owner, busy automation, changed page or recent human input prevents transfer. `tot_browser_release` makes an owned tab available without closing it. A lost reply retains the uncertain reservation until current device inventory confirms which binding owns the page; it never automatically repeats the claim or opens a replacement. Newly opened automation pages also stay in the background.

`tot_browser_status` remains conversation-scoped. `tot_browser_list` lists origins and fresh opaque references across Tot, persona and user tabs on that exact desktop. It does not reveal titles, URL paths, account text or another device's tabs. Same-origin matches keep separate references; ambiguity requires clarification or manual selection. `tot_browser_close` requires explicit user authorization and a reference minted for the same conversation, request/run and device connection. References expire after 60 seconds and cannot be reused after a close attempt. A thread can close its agent-created tab by ID on a later turn. The list identifies the original opener even after a handover. An explicitly requested close follows the exact local tab ID through navigation and takes effect during input or automation, including on pages with unsaved changes. Standalone hosts also support listing and closing server browser tabs. Uncertain outcomes require a fresh list, not a replay.

Use `tot_browser_status` to find your own tabs before opening a page. By default, a background open prefers an owned tab on the requested site and otherwise uses the current owned tab. Use `reuseExistingTab=false` when both pages need to stay open. Main Tot can resume an agent-created tab from a completed turn on the same browser. Unfinished work keeps its own tabs. An idle project worker keeps its tabs for follow-ups. Another worker never automatically takes them, even on the same development site. Once the owning worker is settled, its unneeded background tabs can be cleaned up.

Local human input is never prevented by the automation relay. Recent input pauses fresh automation for 1.5 seconds. Input during an in-flight interactive command invalidates its result; already-dispatched effects cannot be undone and are not replayed. Read/evaluation traffic no longer masks human input as synthetic automation. The existing short suppression window for synthetic CDP input remains; genuine input exactly overlapping synthetic input requires physical-device acceptance.

Web clients retain their separate host-browser surface and cannot borrow a desktop browser. Existing host tabs from the shared-host regression are not moved or closed. A desktop surface saved with a host tab identity offers a local address entry instead of connecting to its stream. Closing that surface removes the local workbench entry without sending a close to the host. Existing device-local sessions and cookie imports retain their original partition.

PR #320 changed desktop registration and rendering to shared host browsing. This correction restores device-local behavior while retaining the stale-inventory fixes and the later native-credential reattachment fix. Full-control pairing and existing transport revocation rules still apply. Use the host's saved Tailscale HTTPS address; no public exposure or new pairing is created.

Native browser menus retain a captured page while overlays are open. Split resizing requires the original captured pointer with the primary button held, and ends on release, cancellation, capture loss or blur. The work-area Add menu omits Agents; the top-right agents control opens one tab per distinct agent/environment and focuses an existing tab on repeated selection. Browser tabs can be opened separately.

Automated file transfer between host and desktop is not implemented: uploads using host paths fail explicitly, and desktop downloads remain unavailable. The native file chooser remains available locally. This limitation does not affect ordinary navigation, reading, clicking and typing.

Local hosting avoids using a vendor cloud computer’s IP, but does not guarantee access to every website. Browser fingerprinting, authentication and site policy still apply. See [Cloudflare’s detection mechanisms](https://developers.cloudflare.com/bots/concepts/bot-detection-engines/).

## Background threads and optional specialists

Tot is the one user-facing assistant. Its default background help consists of temporary native child threads, dispatched asynchronously with bounded context and stable request identities. Do not create or name bots. Child reports and orchestration payloads stay out of the main chat; Tot supplies the useful answer. Accepted child work retains its original request across later messages and parent-turn completion; request reads expose the associated child task IDs. Tot reports results back in the main conversation and keeps unrelated requests separate.

The coordinator no longer advertises specialist-profile management. Existing saved profiles and routine bindings remain intact for compatibility; ordinary delegation does not need them. Native children cannot borrow Tot’s persistent-state tools or regular-T3 credentials. They return results and project handoffs to Tot, which owns synthesis and authorized project dispatch.

## Chat feedback

A plain-text send adds its bubble and working indication synchronously before the RPC response. Acceptance and visible-turn events are independent: the optimistic row remains until the real timeline row exists, with the same message identity. Ordinary Sending/Sent labels are removed. Definite rejection restores the draft; uncertain acceptance remains visible and is reconciled without automatic resend. Completed/failed/interrupted runs end the local working indication.

## References and competitive scope

Compared the affected messaging and browser behavior with read-only `t3-tot-checker` at `c58d558e10e3fb238afc62746a857c6bfa764296`. The stream client is adapted from pinned T3 `packages/client-runtime/src/preview/serverBrowserStream.ts`, revision `16918b57d6754d6f145e9b6367c825aa31a740da`, with its MIT attribution in `web/src/lib/chat/LICENSE.t3`. Tot’s backend pin and dependencies are unchanged.

[Grok Bot’s overview](https://docs.x.ai/grok-bot/overview) describes specialized bots, collaboration, persistent cloud computers and recurring work. Tot’s specialist layer adopts bounded roles and native result delivery while retaining local host execution and existing project ownership. It does not add Grok’s complete connector catalog, demonstration-based workflow learning or cloud uptime.

[Claude Duet](https://claude.com/resources/articles/claude-duet) emphasizes an ongoing conversation, connected apps, proactive updates and background cloud work. Its [official getting-started guide](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) says users cannot currently watch or take over its browser. Tot’s visible, directly usable local desktop browser is a concrete differentiator, alongside configurable models and repository-specific delegation. These are architecture/product comparisons, not a head-to-head performance benchmark or a claim of full parity.

## Verification for alpha.19

35 focused checks passed across chat send/acceptance, shared-browser state, specialist dispatch and authority, instruction bounds, native harness compatibility and routine execution. An isolated real Tot backend and two browser clients verified shared page identity, keyboard input, exclusive human control and hand-back. The affected UI check verified that the menu preserves the page and that hover, released buttons and window blur do not continue split resizing.

No physical Mac-to-Linux/Tailscale session or live model-selected specialist run was exercised. The retained Electron-only menu capture has an updated dedicated verifier, which was not run here. A scoped type check exposed existing diagnostics outside the new browser code; this is not a claim of a clean repository-wide type check. Linux and Mac packaging, isolated startup and publication passed in [release workflow 39964954280](https://github.com/hapwi/tot/actions/runs/39964954280); the exact delivered source and asset verification are recorded in [the changelog](../CHANGELOG.md#060-alpha19---2026-10-23).

## Verification for alpha.20

Focused updater, tab reuse, browser ownership, web/desktop isolation, child routing, transport, package-import and instruction-bound checks pass. An isolated real backend and two Electron clients verified native clicking/typing, backend adoption of an already-loaded local page, and navigation over the device automation relay without changing the other client. This exercised the relay directly; no live model turn was started. The affected screenshot was inspected.

Physical Mac-to-Linux/Tailscale operation was not exercised. An existing native-integration assertion still expects reference-identical worker tool schemas, although specialist dispatch decorates those schemas. The scoped type check still reports existing diagnostics outside the new browser path; no clean full-suite/type-check claim is made. Linux and Mac package verification, isolated startup and publication passed in [release workflow 39974011130](https://github.com/hapwi/tot/actions/runs/39974011130). The exact released source and asset proof are recorded in [the changelog](../CHANGELOG.md#060-alpha20---2026-10-23).


## Device-routing verification limits

Focused regressions use temporary stores, fake Mac/Linux clients, fake WebContents and isolated server rendering. They cover desktop identity registration, local-surface selection, Tot/persona routing, stale device identity, origin-only discovery, authorized cross-owner close, connection isolation and human input during pending automation. They do not inspect or alter real user tabs. Physical Mac-to-Linux acceptance, native focus/compositing and simultaneous real hardware/CDP input remain unverified. The optional real Electron tab-management verifier requires a separate installed test Electron runtime and display; it is not run as a substitute against the user's installed Tot application.
