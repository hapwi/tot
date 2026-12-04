# Unreferenced code removed

The removal deletes 1,022 source lines without replacing a live feature.

| Module | Lines | Why it can go |
| --- | ---: | --- |
| `web/src/components/app-sidebar.tsx` | 159 | No source, fixture, entry point, or dynamic loader imports the old AppSidebar. |
| `web/src/components/goal-card.tsx` | 324 | No caller imports GoalCard. The current Tasks and conversation cards are separate components. |
| `web/src/components/running-agents.tsx` | 495 | Neither RunningAgents nor AgentsPopover has a caller. Live worker views are separate. |
| `src/update-sequence.ts` | 44 | No caller runs either exported helper. The file has no top-level effects. Host and client update entry points remain in place. |

The search covered tracked paths and exported names, including tests, scripts, native sources, and build entry points. Standalone verification and migration scripts with no imports were left in place because callers can invoke them directly. Tot's package is private and the removed modules were not exported as a package API. No release script, installer, dependency, or license file changed.

The Vite web build completed before and after the deletion using the same local dependency versions. All 458 JavaScript files matched after normalizing the 16 changed chunk names that reference the stylesheet or another renamed chunk. The HTML matched after the same normalization. Tailwind omitted utilities referenced only in the retired components, including their scroll-fade rules. The comparison found no new declarations except a selector regroup for the existing sidebar foreground color. All other emitted asset hashes matched, including both packaged license files. This checks the compiled web artifact, not a running desktop or iPhone client.
