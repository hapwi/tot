# Mobile surfaces and remaining differences

Source baseline: `ce0b20cd`, checked against `origin/main` on 2026-11-02. This inventory describes source behavior. It does not identify the client installed on a particular phone.

| Area | Mobile web / PWA | Native iPhone |
| --- | --- | --- |
| Client | Host-served React interface, shared with desktop | Separate SwiftUI client and independent development version |
| Chat | Shared timeline, composer, history, attachments and decisions | Native conversation, history, attachments, decisions and protected recent-state restoration |
| Tasks / workers | Shared task details and exact worker threads | Native task details, exact worker threads and completion cards |
| Settings | Desktop management pages; Browser hidden on phones | Appearance, companion, conversation, model, connection and notifications |
| Apps / plugins | Shared catalog, setup and management, subject to host/provider access | Installed connection summary and workflow prompts; management remains on host |
| Updates | Host update information; desktop app updater requires desktop | Separate development builds; no desktop updater |
| Browser / presentations | Desktop browser excluded from mobile workbench | Isolated on-device WebKit browser; no desktop browser control or HTML/video presentations |

Evidence: [host/client delivery](desktop-install.md), [native capabilities](../apps/native/README.md), [web settings](../web/src/components/settings-dialog.tsx), [native settings](../apps/native/Shared/Features/Settings/SettingsView.swift), [native connections](../apps/native/Shared/Features/Settings/EverydayWorkflowsView.swift), and [mobile navigation checks](../test/mobile-workbench-navigation.test.ts).

Native settings still lack the desktop Projects, Personas, Routines, Providers and Hapstack management pages. Recent main already includes the grouped mobile settings selector and worker-review corrections from 0.9.1; this work preserves them.

## Dialog improvements

Before this change, project selection and plugin details used layout-viewport positioning even when the keyboard reduced the visible area. A rendered 390 × 844 project picker extended to 726px while a simulated keyboard left only 445px visible. Settings had its own viewport treatment, but the shared dialog primitive did not.

Shared mobile dialogs now use the existing visual-viewport height and offset, safe-area insets and contained scrolling. The project picker has larger touch targets and a shrinking folder list. Dialogs opened by ordinary buttons restore focus to their opener when closed; explicit autofocus handlers retain control.

The data model remains Tot's existing viewport bounds. The Model the Domain principle favors that shared state over a second keyboard detector. No native client, provider permission, update or installation behavior changes.

The focused browser fixture checks real project and plugin components at 390 × 844, 320 × 568, 844 × 390 and 1280 × 800. It uses mocked read responses and makes no project/plugin changes. It covers simulated keyboard geometry and safe areas, scroll reachability, name retention, touch targets, overflow and focus restoration. It uses a separate Vite cache under `.tot/` and requires the existing Playwright runtime:

```sh
TOT_PLAYWRIGHT_PACKAGE=/path/to/runtime/package.json node test/fixtures/check-mobile-dialogs.ts
```

The runtime must resolve `playwright-core`; the fixture uses `/usr/bin/chromium`. Synthetic geometry is not a physical keyboard test. iOS Safari, installed PWA behavior, VoiceOver, native compilation and physical-device performance remain unverified in this Linux worker. No speedup is claimed. No app is published, installed, activated or restarted by this work.
