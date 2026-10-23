# Shared browsing and specialists

Tot owns its chat backend, browser sessions and specialist profiles. It reuses T3 Code’s open-source browser/orchestration implementation inside that separate backend. It does not use the running regular T3 application's tabs. Regular T3 remains the connected project-worker application.

## Browser and remote devices

Desktop Browser tabs run in Electron on the requesting computer. Opening Google on Mac does not open it on Linux. Clicking and typing are native and require no Take control/Hand back switch. Tot's `preview_*` tools use that same device's tabs; native child tasks inherit the originating device with their own thread-owned tabs. A disconnected desktop fails explicitly without opening a replacement on another computer.

Tot reuses T3's desktop CDP relay and backend browser channel. Only automation commands and results cross Tot's authenticated connection; desktop pages are not video streams. Request ownership binds the exact paired device, desktop instance, thread and tab. Local user input briefly takes precedence over automation. The web version still uses the host browser stream because a website cannot embed arbitrary native browser tabs.

Use the host's saved Tailscale HTTPS address and existing full-control device pairing between computers. `localhost` in a Mac browser means the Mac; use a reachable development address such as `http://haplinux:3000` for Linux-hosted work. No public Funnel or development-port exposure is created. Older streamed tabs offer **Open on this computer**; their host cookies do not migrate. Existing native desktop logins remain in the same local browser partition.

Native browser menus retain a captured page while overlays are open. Split resizing requires the original captured pointer with the primary button held, and ends on release, cancellation, capture loss or blur. The work-area Add menu omits Agents; the top-right agents control opens one tab per distinct agent/environment and focuses an existing tab on repeated selection. Browser tabs can be opened separately.

Automated file transfer between host and desktop is not implemented: uploads using host paths fail explicitly, and desktop downloads remain unavailable. The native file chooser remains available locally. This limitation does not affect ordinary navigation, reading, clicking and typing.

Local hosting avoids using a vendor cloud computer’s IP, but does not guarantee access to every website. Browser fingerprinting, authentication and site policy still apply. See [Cloudflare’s detection mechanisms](https://developers.cloudflare.com/bots/concepts/bot-detection-engines/).

## Specialists

Create and manage roles conversationally with `tot_specialists`. Each saved profile has a short stable ID/name, one job, anti-jobs, voice and wake policy. Saving returns the persisted readback. Profiles are Tot-owned data; task execution and completion remain native orchestration state.

Tot passes `specialistId` to native `delegate_task` for bounded research/browser work, or to supported regular-T3 worker launch/send calls for project work. The selected profile is added to the actual assignment without changing target models/options, workspace binding, permissions or task receipts. Native children cannot borrow Tot’s persistent-state tools or regular-T3 credentials; they return project handoffs to Tot. Tot synthesizes their results and evidence. Model options in child activity accept both native array and object forms.

Wake is on-demand, routine, or both. Routine profiles require existing Tot routine IDs and separate scheduling authority. The scheduler snapshots the selected profile into each future occurrence using its existing durable dispatch journal. Saving a profile creates no timer, and deleting one never deletes accepted work or a routine. No default employees, unsolicited healthchecks or additional scheduler are installed.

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
