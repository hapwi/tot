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
