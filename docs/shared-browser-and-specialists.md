# Shared browsing and specialists

Tot owns its chat backend, browser sessions and specialist profiles. It reuses T3 Code’s open-source browser/orchestration implementation inside that separate backend. It does not use the running regular T3 application's tabs. Regular T3 remains the connected project-worker application.

## Browser and remote devices

New desktop and web Browser tabs use the same authenticated browser stream from the Tot host. Clients in the same conversation see the same thread/tab identities and host profile. `localhost` means the Tot host. Take control to interact, then hand the page back to Tot. Existing stream authorization, device grants and exclusive control still apply.

New messages register for shared host browsing instead of binding automation to the requesting desktop's Electron browser. Private children keep their own thread-owned tabs on the host. Existing device-bound requests and native tabs retain their exact device ownership and local browser partition. They are not closed, migrated or silently rebound. Local cookie imports continue to affect only that device's legacy native profile; cookies, passwords and passkeys are not copied into the host browser.

The preview stream reconnects after transport loss and refreshes inventory after a closed-tab response. The event subscription also refreshes inventory on reconnect. Replies and events from disconnected subscriptions cannot restore stale tabs or mark a disconnected browser connected. A missing shared tab offers a new address entry without replaying the old operation. Legacy native commands reconcile closed-tab IPC errors against fresh native inventory without replaying the command.

Use the host's saved Tailscale HTTPS address and existing full-control device pairing between computers. No public Funnel or development-port exposure is created. Host browser setup and login remain prerequisites. Existing device-local sessions stay available in their original tabs.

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
