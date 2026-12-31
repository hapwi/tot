# Working on Tot

Read `README.md` and `docs/product-brief.md` for the agreed product direction. Tot is the user's persistent head developer and project lead, with its own projects, project-worker threads, conversation and background coordination. Regular T3 Code remains a separate application. Its primary interface is a simple, polished chat with compact work activity.

## Repository hosting

- TanStack Source is authoritative for Tot. Use `https://source.tanstack.com/hapwi/tot.git` as `origin` and `src` for issues, PRs, reviews and checks. Push feature branches only to Source.
- The [GitHub mirror](scripts/github-mirror/README.md) receives merged `main` from Source. Run Tot Dev and development checks locally. Use GitHub Actions for release builds, signing and distribution. Before an authorized release, verify GitHub main matches the approved Source commit. Follow the release policy for recording the final tag on Source.

## Working preferences

- The UI is the Rune desktop app (`apps/rune`) and the iPhone app (`apps/native`).
- Treat mini chat as the same conversation at a smaller size. Share the main composer’s features, actions and draft state, and account for both expanded and minimized mini chat when changing the composer.
- Work efficiently. Read only the files and context needed for the task.
- Only use development-session helper subagents when the user explicitly requests them. This restriction does not prevent Tot from using its own project threads for user-requested work.
- Make focused changes. Avoid unrelated cleanup, speculative features, unnecessary dependencies, and package upgrades outside the request.
- Make reasonable assumptions for routine choices. Ask only when missing information materially affects the result.
- Do not perform a separate general review or routine full-suite validation.
- Run the smallest check needed to diagnose a reported failure, satisfy an explicit acceptance criterion, or meet an applicable repository requirement. Otherwise omit tests, builds, linters, and type checks unless requested.
- Inspect only the affected UI when browser inspection is requested or needed to assess visual behavior.
- Keep updates and final responses concise. State what changed, which checks ran, and any unresolved limitation. Never claim verification that was not performed.
- Keep the primary checkout on `main`. Default to one branch and worktree per independent PR from freshly fetched `origin/main`. Reuse the assigned worktree for follow-ups. Honor explicit bases, stacked dependencies and requests to work in a specific checkout. If fetch fails, disclose any cached base and refresh before integration.
- Coordinate overlapping edits and shared build outputs. In a shared checkout, assign disjoint files and wait for other writers to finish before switching branches, resetting, stashing, committing, building or installing.
- Before merging, refresh the base and resolve conflicts in the PR worktree. After a verified merge, fetch again and fast-forward local `main` in place only when clean and idle. Verify it matches `origin/main`. Report blockers without disturbing local work or blocking independent remote-based starts. Clean up only verified merged, clean, idle task worktrees and their owned branches.
- Check Git status before editing and at handoff. Checkpoint only your scoped, checked changes on the assigned branch unless the user asks to leave them uncommitted. Preserve pre-existing staged and unstaged changes and name any leftovers. A local commit does not authorize shipping or deployment.
- After opening, reopening or updating a Tot PR, run `bun scripts/pr-labels.ts <number>` to refresh its size and author labels. The Source owner is trusted automatically. Other authors are checked with Mitchell Hashimoto’s Vouch against `VOUCHED.td` on main (requires mise and Git with clone --revision support). Use `--all` to provision missing labels and refresh all open PRs.
- Open a focused PR for all development changes and inspect required checks without waiting for permission. Wait for the user’s explicit approval for that PR before merging or enabling auto-merge. Never push commits directly to main. Running clients and hosts stay pinned to their installed artifacts. Merging does not authorize preparing, building or publishing a release; each version needs the user’s go-ahead. Merging or publishing does not authorize installation, activation or restart; those require the user's explicit instruction.
- Keep development and test outputs separate from paths used by running services or clients. Inspect the actual runtime paths before assuming a source checkout or build output is isolated.
- Update `CHANGELOG.md` for user-visible changes. Entries describe what changed for the user, never where the idea or code came from: no comparisons to or credit for other products, projects or references ("like T3 Code", "in the style of", "adapted from"). Keep unapproved work under Unreleased; record release dates, versions and commits only from verified release evidence.
- Tot releases use stable SemVer starting at `0.1.0`; historical alpha releases retain their original identities. Follow [the release policy](docs/release-policy.md) for version selection, metadata and delivery evidence. Local preparation is not shipment.

## Authority

Workspace access does not expand the user's requested scope. Preserve explicit approval gates and action-specific authorization. External messages require sending authority. Deployment requires authorization for the target environment and audience. Do not infer permission for production database writes, destructive migrations, or unrelated deletion from a request to implement or fix code.

## Integration

Tot owns its Blood backend in `backend/blood/`, with offline peers in `backend/blood-fixtures/` and the Blood dev launcher in `scripts/blood/`. Build and change these directly. Keep the retired execution server and Node host out of the build. The historical T3 source reference is documented in `docs/t3-chat-baseline.md`. Preserve the upstream MIT notice in `vendor/t3/LICENSE`. Use `/home/hapwi/github/t3-tot-checker` only as a read-only engineering reference. Compare relevant upstream behavior before adapting beneficial code and practices, preserving attribution and Tot's product boundaries and backend contracts. Never modify that reference checkout as part of Tot work.

For Yoji interface references, use the local checkout at `/home/hapwi/github/yogi-tot-checker`. Its renderer lives in `src/renderer/src/`. Keep Tot adaptations in Tot and preserve applicable upstream license and attribution notices when bringing over source.

The Blood host owns all new project execution, including its V2 event log and projections. Use native project threads for implementation. Worker results and unfinished-request checks queue into the main conversation as notifications, after Tot's current reply. Preserve existing external T3 execution references by exact environment/thread/run without moving or relaunching them. Import repository registrations through supported APIs, never another app's private database. Validate retained external integration against supported interfaces. Tot may use its own project threads for user-requested work. Development-session helper subagents still require the user's explicit request.
