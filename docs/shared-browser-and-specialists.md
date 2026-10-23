# Shared browsing and specialists

Tot owns its chat backend, browser sessions and specialist profiles. It reuses T3 Code’s open-source browser/orchestration implementation inside that separate backend. It does not use the running regular T3 application's tabs. Regular T3 remains the connected project-worker application.

## Browser and remote devices

New Browser tabs and Tot’s native `preview_*` tools address the same environment, thread and tab IDs. Tot can discover a user-opened tab with `preview_status`; an empty inventory means it should open a tab, not claim that computer use is unavailable. Native child tasks have separate thread-owned tabs, shown in Tot with a Specialist label. User-opened tabs start under human control. Hand back releases control to automation; another viewer cannot steal a human's control.

The page executes on the Tot host. A Mac connected to a Linux host sees and operates that Linux browser through the same authenticated connection as chat. Tab RPCs reuse the existing chat socket; the visible page has a separate frame/input WebSocket. Hidden surfaces stop streaming, frame decoding keeps only the latest waiting frame, and pointer movement is coalesced per animation frame. There is no duplicate chat backend or continuous tab-list polling.

Use the host’s saved Tailscale HTTPS address and existing device pairing between computers. The app derives RPC, stream, file-upload and download URLs from that connected origin. It does not guess a hostname or replace it with the requesting computer’s localhost. `http://haplinux:3000` can be an explicitly configured private development URL or redirect to the canonical HTTPS app. A development page at `http://127.0.0.1:3000` is valid inside the Linux-hosted browser even when viewed from a Mac; opening that URL externally on a remote client is disabled because it would target the wrong computer. Existing Tailscale listeners and pairing gates are preserved; no public Funnel or arbitrary development-port exposure is created.

Older Electron-only tabs remain available with **Share with Tot**, which reopens their URL in the host browser. Their cookies/logins do not migrate. The legacy menu now uses a captured page behind its DOM menu; shared streamed pages stay visible naturally. Split resizing requires the original captured pointer with the primary button held, and ends on release, cancellation, capture loss or blur.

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

[Claude Duet](https://claude.com/resources/articles/claude-duet) emphasizes an ongoing conversation, connected apps, proactive updates and background cloud work. Its [official getting-started guide](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) says users cannot currently watch or take over its browser. Tot’s visible host browser and hand-back workflow are a concrete differentiator, alongside configurable models and repository-specific delegation. These are architecture/product comparisons, not a head-to-head performance benchmark or a claim of full parity.

## Verification for alpha.19

35 focused checks passed across chat send/acceptance, shared-browser state, specialist dispatch and authority, instruction bounds, native harness compatibility and routine execution. An isolated real Tot backend and two browser clients verified shared page identity, keyboard input, exclusive human control and hand-back. The affected UI check verified that the menu preserves the page and that hover, released buttons and window blur do not continue split resizing.

No physical Mac-to-Linux/Tailscale session or live model-selected specialist run was exercised. The retained Electron-only menu capture has an updated dedicated verifier, which was not run here. A scoped type check exposed existing diagnostics outside the new browser code; this is not a claim of a clean repository-wide type check. Linux and Mac packaging, isolated startup and publication passed in [release workflow 39964954280](https://github.com/hapwi/tot/actions/runs/39964954280); the exact delivered source and asset verification are recorded in [the changelog](../CHANGELOG.md#060-alpha19---2026-10-23).
