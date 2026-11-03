# Chat and workbench refinement

Tot keeps its persistent conversation and existing workbench. The redesign improves those controls rather than introducing a new workspace model.

## Upstream comparison

Reviewed Maria's unmerged T3 Code redesign PR descriptions, linked shell/composer/settings/panel screenshots and downloaded code diffs on November 3, 2026. The inspiration is the shared geometry and hierarchy, not T3 branding. Existing MIT attribution remains in the adapted components.

| Source | Adaptation for Tot |
| --- | --- |
| [Shared controls and shell #28839](https://github.com/pingdotgg/t3code/pull/28839) | Quiet header buttons and inset form fields. Keep Tot's black canvas, companion and color preferences. |
| [Composer and timeline #28840](https://github.com/pingdotgg/t3code/pull/28840) | One composer tray for questions and approvals, a visible focus boundary, larger prompt and conversation text, and touch-visible message actions. Keep independent answer and chat forms. |
| [Panels and supporting pages #28841](https://github.com/pingdotgg/t3code/pull/28841) | Consistent work-area header hierarchy. Preserve project, file, changes and result actions. |
| [Settings and setup #28842](https://github.com/pingdotgg/t3code/pull/28842) | Quieter grouped rows, inset fields, fewer decorative borders, a stronger page heading and narrower navigation. Preserve settings search and mobile selection. |
| [Voice #28844](https://github.com/pingdotgg/t3code/pull/28844) | No voice implementation. Microphone and remote paths are outside this visual change. |
| [Workspace panes #28845](https://github.com/pingdotgg/t3code/pull/28845) | Clearer tabs and keyboard-focus visibility. Retain Tot's existing resizable work area rather than adopting horizontally scrolling columns. |

## Decisions and validation boundary

Hapstack's Experience First principle favored a coherent chat and composer over more controls. Model the Domain favored retaining the existing typed workbench, question and chat models. This change adds no execution state or backend contract.

The workflow compared upstream evidence, changed existing presentation, then used isolated browser fixtures for the affected UI. No helper agents or separate general review were used. Source dependencies were installed in the bound worker checkout with the lockfile. Preview caches and screenshots stay in `.tot/ui-redesign`, separate from installed clients and services.

The isolated visual fixture uses production composer, question, message, settings and workbench components with synthetic data. It checks 1280×800, 390×844 and 320×568 layouts, light/dark appearance, independent question forms, draft retention and settings bounds. It does not establish native desktop overlay, iOS keyboard, real approval execution or live provider acceptance. Exact commands and final results belong to the worker handoff, not release metadata.

## Composer structure correction

The installed 0.9.8 desktop client manifest identifies source `98fad1a4`, which includes #384. That refinement was installed when inspected. Its large single-surface composer and embedded working cards still did not match the requested redesign.

Compared the user's Maria screenshot with the actual [#28840 composer capture](https://uploads-production-47e4.up.railway.app/files/b4be967d-bf67-46ae-a810-6fb29a1eecf6/after-composer-dark.png) and `ComposerSurface.tsx` / `ChatComposer.tsx` at PR head `9337d4f508ff547667c416889adb30e6cbe11e72`. Read the other supplied stack PR descriptions for shell, panels and settings context. Preserve T3 attribution in `vendor/t3/LICENSE`.

The correction uses a raised 48px prompt above a shallow 32px model/settings tray. Attachment, stash and send/stop actions sit beside the prompt. Desktop exposes current reasoning/access labels; narrow layouts retain the existing settings popup. Conversation context replaces T3's branch control because Tot's continuing conversation spans projects. A quiet inset pane gives the reading column its own surface while preserving the centered companion. Phones use the full viewport.

Working and project activity now sit outside the tray in a 24px plain status line. The busy companion card loses its duplicate avatar and border. Status announcements, project popovers, pause/resume controls and the header task list retain their existing state logic. Idle leaves the reserved line empty to avoid shifting the editor.

`test/fixtures/check-ui-redesign.ts` captures production composer and activity components with synthetic local session data at desktop, mobile and narrow widths. It checks idle/active/light layouts, task-list access, settings access, retained drafts, multiline limits and overflow. The shell and message content in this fixture are staged. It does not establish installed native-overlay geometry, iOS keyboard handling or real-provider execution. No install or restart is part of this change.
