# Mobile surfaces

The iPhone app connects to the same Tot host as desktop. This inventory describes the redesigned source and its paired-host requirements. The iPhone build and release schedule is independent of desktop.

| Area | Native iPhone |
| --- | --- |
| Conversation | SwiftUI timeline, native Markdown, paginated history, live activity, multi-task references, photos and files, replies, prompt suggestions, persona selection and addressing, inline questions and approvals in their owning threads |
| Composer | Liquid Glass controls, protected drafts and retry receipts, shared saved prompts with attachments and context, workflow preparation and model options |
| Tasks | Active, Up next and Done views, schedules, reviews, follow-through, proof links, worker threads, questions and approvals |
| Results | Worker and project outcomes, pull requests, release cards, thread-bound previews, published HTML, images and video |
| Management | Projects, Personas, Routines, Hapstack, Providers, Apps & connections, devices, host updates, theme selection and custom CSS editing use desktop’s management components in bundled phone panels |
| Personal settings | Host theme colors, companion, instructions and preferences, model settings, native notifications and pairing |
| Provider limits | The desktop chart icon in chat and the Provider limits row in Settings open account windows, reset times, provider notices, external links and confirmed reset credits with full-control access |
| Browser | Separate on-device WebKit browser. Desktop Work area, its remote browser and host workspace editing are excluded. |

Native SwiftUI surfaces consume the bundled host theme palette. Custom CSS applies to web content. The phone’s notification permission, stored credentials, keyboard, and app updates belong to iOS. Host administration and provider sign-in retain their existing host and provider requirements. Use a matching host build for saved file transfers, context-bearing messages, persona messages with photos, and account limits.

The native checks cover an unsigned generic iPhone build, draft and wire behavior, and phone-width projects and routines in macOS WebKit. The WebKit fixture covers a denied write, device metadata and the handoff from a routine to a native draft. Run `apps/native/Tools/check-panels.sh /path/to/built/panels` on macOS. Simulator interaction, physical-device appearance and live provider-account actions need separate device or account evidence. [Native build instructions](../apps/native/README.md)

## Mobile web dialog checks

Before this change, project selection and plugin details used layout-viewport positioning even when the keyboard reduced the visible area. A rendered 390 × 844 project picker extended to 726px while a simulated keyboard left only 445px visible. Settings had its own viewport treatment, but the shared dialog primitive did not.

Shared mobile dialogs now use the existing visual-viewport height and offset, safe-area insets and contained scrolling. The project picker has larger touch targets and a shrinking folder list. Dialogs opened by ordinary buttons restore focus to their opener when closed; explicit autofocus handlers retain control.

The data model remains Tot's existing viewport bounds. The Model the Domain principle favors that shared state over a second keyboard detector.

The focused browser fixture checks real project and plugin components at 390 × 844, 320 × 568, 844 × 390 and 1280 × 800. It uses mocked read responses and makes no project/plugin changes. It covers simulated keyboard geometry and safe areas, scroll reachability, name retention, touch targets, overflow and focus restoration. It uses a separate Vite cache under `.tot/` and requires the existing Playwright runtime:

```sh
TOT_PLAYWRIGHT_PACKAGE=/path/to/runtime/package.json node test/fixtures/check-mobile-dialogs.ts
```

The runtime must resolve `playwright-core`; the fixture uses `/usr/bin/chromium`. Synthetic geometry is not a physical keyboard test. iOS Safari, installed PWA behavior, VoiceOver, physical-device appearance and performance were outside this web fixture. No speedup is claimed. No app is published, installed, activated or restarted by this work.
