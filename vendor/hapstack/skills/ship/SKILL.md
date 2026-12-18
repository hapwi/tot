---
name: ship
description: Ship PRs or scoped local work with shared version and changelog tracking,
  following the project’s release policy and optional nightly workflow. Handle
  "release this", select the recommended version by default, and clean up delivered worktrees and PR branches safely.
  Deployment is separate.
metadata:
  version: 0.1.0
license: MIT
---

# Ship

Ship the work identified by the user or current conversation using `git` and the selected host’s available review tools. Use `gh` only for GitHub repositories. In this skill, “PR” also includes a host’s equivalent merge request. Subject to the [runtime authority limits](../hap-mode/references/runtime.md), an explicit shipping request such as “ship this”, `$ship`, or an authorized Full send merge covers committing the scoped work, preparing its version when the applicable policy calls for it, maintaining its changelog, pushing, merging into the default branch, and safely cleaning up its delivered worktrees and merged PR branches. This includes implementation worktrees created before ship began when ownership, delivery, and non-use are proven below. “Main” means the repository's actual default branch. Reuse approvals that already cover the exact action and target. Preserve separate approval gates. Select the recommended version when the project policy calls for one. Ask only when an unresolved compatibility decision or conflicting release policy prevents that selection.

“Release this” uses the same version-and-delivery workflow and follows the project’s existing release process. Neither phrase by itself introduces tags or GitHub releases. Create or publish those only when explicitly requested or required by the established project release workflow; a historical tag alone does not establish that requirement. A project that tracks releases solely in its manifest and changelog continues doing so. Neither phrase authorizes deployment commands, package-registry publishing, or notification messages. Existing repository automation may run after a push or merge; honor active constraints on its consequences.

Use one shared flow for version tracking and a changelog. Optional nightly support adds candidate publication and stable promotion to that flow. A plain development commit, push, or build is not a release and does not trigger release-version questions or stable bumps.

Editing this skill alone does not authorize shipping or releasing the current repository. Apply explicit user overrides, such as shipping without a version bump. Follow the project's versioning policy and configured release tooling. Read the optional bundled setup configuration as described below; a configured preference never bypasses a concrete repository approval gate.

## Portable configuration

Read [the runtime contract](../hap-mode/references/runtime.md) for host features, action authority, and Tot or T3 PR registration and watching.

Read [configuration](../setup-hapstack/references/configuration.md) when that bundled file is available. Resolve the project configuration before global configuration. When no configuration exists, use the project’s existing version/release policy, merge convention, and tools; do not apply another user’s preferences. If this skill was installed alone, these defaults are sufficient.

Version preparation follows the selected policy: `project` uses the repository convention; `bump-on-ship` prepares a version for each authorized shipment where a version source exists; `release-only` changes the version only for an explicit release request. These preferences determine when a version is needed. Follow a supplied target version. Otherwise select the recommended version from the project policy and included changes without a routine version question, and report the choice and rationale. Preserve established prerelease progression and concrete approval gates. Ask only for an unresolved compatibility decision or conflicting release policy. Explain a skipped version bump rather than inventing a version source.

`nightly` defaults to `false`. When enabled, read [optional nightly releases](references/nightly-releases.md) before release preparation or publication. It defines development delivery, published candidates, exact-commit promotion, and version ownership. The setting alone grants no setup or publication authority. With nightly disabled or omitted, use the project’s existing delivery mechanism and the shared tracking below.

## Discover and prepare

- Read applicable repository instructions. Inspect `git status --short`, the current branch, `git worktree list --porcelain`, remotes, and tracking branches. Record the starting state and map task-owned worktree paths, branches, and HEADs to the requested work using conversation or host task records. Creation time and a matching branch name alone do not prove ownership. Identify which local changes belong to the requested shipment. Commit only that work and its version/changelog updates; preserve unrelated edits. Never automatically stash, reset, or discard work.
- Resolve the delivery remote before choosing a provider tool. Honor an explicit user target; otherwise inspect branch upstream/push configuration and remote fetch/push URLs. Use `origin` when it is the unambiguous delivery target, regardless of provider. If fork/upstream or conflicting push destinations make the target ambiguous, ask before mutation. Never substitute a GitHub remote merely because `gh` is available.
- Resolve the selected remote’s actual default branch from its advertised HEAD (`git ls-remote --symref REMOTE HEAD`) or verified provider metadata; a cached `refs/remotes/REMOTE/HEAD` can be stale. If neither establishes the default, ask rather than guessing `main`. Do not change remote URLs or tracking configuration to make the workflow fit.
- Select the provider path below. Check `gh` authentication and repository identity only for GitHub (including a verified Enterprise host). For other providers, use available host-specific tools for PRs and policy; plain Git delivery does not require GitHub authentication.
- Fetch that remote with pruning. This refreshes remote-tracking references; it does not authorize deleting local branches.
- If the user names a PR number, URL, or branch, resolve that exact PR and verify the repository. A URL pointing elsewhere is not permission to operate on a different checkout. If already merged, verify its merged head and inspect any remaining cleanup instead of attempting another merge.
- When no exact PR was specified and the selected host has an available PR interface, discover open PRs, including drafts, retrieving every page or checking for truncated results. Prefer the current branch's PR as the candidate. Use the current conversation or current branch to select an unambiguous candidate; if a discovered PR is not identified by that context, ask for selection. If several unrelated PRs are plausible, present a short numbered list and ask which to ship; do not select the newest, all PRs, or only PRs authored by the user without justification. With no relevant open PR, ship clearly scoped local changes or commits directly using the local workflow below. If neither scoped work nor a release request exists, report that there is nothing to ship; do not manufacture a version-only shipment. Do not create an unrelated PR.
- Build the dependency graph before merging. Read [stacked-prs.md](references/stacked-prs.md) whenever a PR has a non-default base, stack metadata, dependent open PRs, or overlapping commit ancestry. Include required ancestors; do not automatically include descendants or unrelated PRs.
- Inspect each candidate's head SHA, base, draft status, mergeability, required checks, reviews, changed files, and diff. Follow required repository checks. Use a clean temporary worktree if local checkout changes would interfere. Do not turn shipping into unsolicited feature development or an exhaustive review.
- Resolve ambiguity and identify blockers before merging. Unrelated dirty work, another worktree using main, or unrelated local main commits can prevent the requested checkout/sync/cleanup. Explain the concrete issue and obtain a handling choice rather than silently stashing or destroying work. Read-only PR inspection can continue while waiting.

### Provider routing

- **GitHub:** On Tot use the runtime’s `tot_pr_read` and `tot_pr_create` where supported. Use `gh` for other authorized operations, explicitly targeting the verified repository and host. The commands below are GitHub examples.
- **Cursor Origin:** For `origin.cursor.com` remotes or `cursor.com/codebase` PR URLs, read [cursor-origin.md](references/cursor-origin.md). Distinguish native Origin repositories from GitHub mirrors before choosing PR tools or verifying delivery.
- **Other Git hosts:** Use their available CLI/API for the equivalent PR operations and required checks. Preserve the same scope, readiness, inspected-head, stack, and cleanup guarantees. Inspect supported commands before use; do not translate `gh` flags by guesswork. If the interface cannot enforce an inspected head or establish required readiness, report that limitation before merging.
- **Plain Git or unavailable review tooling:** For clearly scoped local work, use the direct Git workflow when repository policy permits it. A non-GitHub remote does not itself require `gh` or a GitHub PR. Infer capabilities from the actual remote and available tools, not its name. If a specific PR was requested, review requirements cannot be established, or policy requires a PR, prepare the scoped work and report the missing host capability; do not treat inaccessible PRs as nonexistent or bypass review by pushing directly. An authentication or API failure is not evidence that a host has no PRs.

GitHub discovery examples; adjust to installed `gh` capabilities and target the verified host/repository:

```sh
gh repo view --json nameWithOwner,defaultBranchRef,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,deleteBranchOnMerge
gh api --paginate 'repos/OWNER/REPO/pulls?state=open&per_page=100'
gh pr view NUMBER --repo OWNER/REPO --json number,url,title,state,isDraft,baseRefName,headRefName,headRefOid,headRepository,headRepositoryOwner,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup
gh pr diff NUMBER --repo OWNER/REPO
gh pr checks NUMBER --repo OWNER/REPO --required
```

Distinguish “no required checks configured” from failed checks, pending checks, or inability to read them. Re-read unknown mergeability after the selected host computes it. Do not bypass protection, dismiss reviews, or mark drafts ready without explicit authorization. Use the repository-required merge queue for a ready, requested PR; do not enable indefinite auto-merge for failing or pending checks unless requested. Never use `--admin` as a workaround.

## Authorization and progress

A PR reference or branch name identifies a target. Require a shipping request and resolve any ambiguity about scope or ownership before delivery. Local shipping can proceed without a PR where permitted.

Give a concise progress update with the repository, selected PRs and inspected heads, merge method/order, checks, and intended worktree/branch cleanup. This is informational, not an approval gate.

Include necessary stack ancestors and ordinary retargeting within the requested shipment; exclude unrelated PRs and unrequested descendants. Ask only for a missing scope decision or a concrete action beyond ordinary shipping, such as resolving ambiguous stack history, rewriting published branches, bypassing protection, or handling local work that prevents safe checkout. Preserve unrelated uncommitted work and branches with additional unmerged commits.

## Prepare the version and changelog

- Before delivery, determine whether the selected versioning policy calls for a release version. If it does not, preserve the version and accumulate the scoped changes under Unreleased. Otherwise inspect the project's authoritative version source, release conventions, and existing automation. Use the requested target version. Otherwise select the recommended increment from the included changes and actual project policy without asking. Use patch for fixes, maintenance, or documentation; minor for backward-compatible features; major for breaking changes, subject to documented pre-1.0 conventions. Continue the established prerelease channel and sequence, such as `0.6.0-alpha.3` to `0.6.0-alpha.4`. Shipping authority alone does not promote a prerelease to stable. Report the selected version and rationale. Ask only when unresolved compatibility or conflicting release policies prevent selection, and preserve concrete repository approval gates. Do not upgrade dependencies.
- Bump once per shipment, including a stack shipped together, not once per commit or retry. Reuse an appropriate version bump already included in the shipment. Update required matching lockfile or workspace version fields with the project's established tools; avoid unrelated lockfile churn or tools that implicitly tag/publish. If existing automation owns versioning, use its established input and verify the resulting bump instead of creating a competing bump.
- Use the project's authoritative changelog path and format. If none exists, establish `CHANGELOG.md` as part of authorized shipping, with an Unreleased section. Accumulate changes there until release. At release, move only included changes into the target version's section dated YYYY-MM-DD, preserve history, and leave unrelated pending entries under Unreleased. Describe the impact of breaking changes and keep migration instructions in separate documentation. Do not create a competing changelog alongside an established one.
- If the project has no version source or convention, prepare a concrete tracking proposal suited to the project, such as a `VERSION` file for a repository without a package manifest. Recommend an initial version and tracking location from the project context. Ask only if that context leaves the starting version or tracking policy unresolved. Do not invent package or runtime manifests. Prepare the changelog and scoped work while that decision is pending.
- Include version/changelog changes in the selected PR before its final checks and head inspection, or in the scoped local commit before pushing. For a stack, place shared version changes in the final selected dependent. If branch ownership or protection prevents updating the selected PR, report the concrete blocker rather than silently merging without the bump.
- Follow mandatory repository checks and run only checks needed for the changed release metadata. Do not add routine full-suite validation. Explain the selected version in the progress update.

### Write public-facing changelogs

Follow the bundled [changelog skill](../changelog/SKILL.md) to find, create, update, or release the changelog and check its project policy. Apply its [writing guide](../changelog/references/writing.md) to both changelogs and release notes. Use **New**, **Improved**, and **Fixed** to describe the shipped product's own changes without reader instructions, other-product comparisons, or origin narration. Before delivery, check Unreleased for missing changes with meaningful user impact.

## Ship local work directly

Use this path when the conversation identifies local work and no relevant PR is being shipped.

1. Inspect the exact diff and outgoing commits. Stage explicit paths or hunks belonging to the shipment, including version/changelog edits, and commit them. Do not include unrelated staged changes or local commits.
2. Fetch the verified remote. If already on the default branch, ensure the outgoing commits are all in scope. Otherwise switch safely to the default branch, fast-forward from the remote, and merge the scoped feature branch. Do not rewrite published history or disturb another worktree. Resolve only routine conflicts within the authorized work; stop for ambiguous conflicts or unrelated changes.
3. Push normally to the verified default branch; never force-push. If remote advancement rejects the push, fetch and inspect before one safe retry. If branch protection requires a PR, create a focused PR through the selected host’s supported interface and use the PR workflow. If that interface is unavailable, report the blocker; do not bypass protection or push to a different provider.
4. Fetch and verify the delivered commit is on the remote default branch. Apply the worktree cleanup gates below to task-owned implementation worktrees. Keep local-only feature branches unless their deletion is explicitly requested; PR branch cleanup follows the proven-merged rules below.

## Merge and verify

1. Confirm merge authority and cleared holds for this PR. Re-read it immediately before acting. Confirm the inspected head SHA and base, required checks/reviews, and readiness. If the head changes, inspect the new commits and recheck readiness before pinning the new head. Ask only if the change materially exceeds the requested PR scope or changes the destination.
2. Merge ancestors before dependents using the chosen, repository-supported method. Use the host’s inspected-head precondition. For GitHub, for example:

   ```sh
   gh pr merge NUMBER --repo OWNER/REPO --squash --match-head-commit FULL_SHA
   ```

   Replace `--squash` with the chosen method. Do not pass `--delete-branch`: cleanup is a separate verified phase, especially for stacks.
3. If a merge queue is required, use the repository-required queue flow. Enqueued or auto-merge-enabled is not merged. Follow the runtime watch lifecycle for authorized monitoring. If it remains pending, report pending and preserve branches. Never clean up a queued PR or merge its dependents prematurely.
4. Confirm the selected host reports the PR merged, record the merge commit and original head, and fetch the updated destination. Follow the stack reference for dependent bases and head changes. Inspect the next PR again after its parent merges.
5. If a PR fails, stop its dependent chain. Re-fetch and inspect a transient failure before one retry; do not loop through overrides. Report completed and unmerged PRs separately. Continue cleanup only where it is independently proven safe and consistent with the requested scope.

## Return to main and clean up

Clean up only worktrees demonstrably belonging to the requested, verified delivered shipment and branches belonging to its confirmed-merged PRs. Read and follow the shared [worktree cleanup playbook](../hap-mode/playbooks/worktree-cleanup.md), including its ownership, delivery, activity, and deferred-cleanup gates. Use its existing read-only audit helper as supporting evidence, never as deletion authority. If installed alone without that playbook, retain worktrees and report the missing safety procedure; branch cleanup still follows the rules below.

Recheck the working tree and inventory. Remove eligible worktrees **before either local or remote branch deletion**. A retained worktree keeps its associated branches available; do not delete a ref out from under an active checkout. Do not block independent safe cleanup or verified delivery on a retained worktree.

- Switch the current checkout to the actual default branch when safe. If it does not exist locally, create a tracking branch from the verified remote/default. Fast-forward explicitly from that remote: `git merge --ff-only <remote>/<default>`. Do not use plain `pull` if it could create a merge commit or rebase local work.
- During PR cleanup, if main is ahead of or diverged from remote, leave its commits intact and report that it is not an exact match. Scoped local shipments use the local workflow above. Do not reset or push it to make the task look complete. If main is checked out in another worktree, do not use `--ignore-other-worktrees` or remove that worktree; report the specific checkout constraint.
- Before removing a worktree or deleting a PR head, confirm no open PR still uses it as its base and no unmerged descendant needs its branch or checkout. Preserve shared stack dependencies until their dependents are safely retargeted or merged.
- Remote deletion: verify head repository ownership and the branch's current remote SHA. Delete only a branch belonging to the requested shipment on the matching remote whose tip is the confirmed-merged PR head. Prefer an exact lease to prevent deleting commits pushed since inspection:

  ```sh
  git push REMOTE --force-with-lease=refs/heads/BRANCH:CONFIRMED_HEAD_SHA :refs/heads/BRANCH
  ```

  Substitute and shell-quote actual values. This is a guarded deletion, not permission for a general force push. If the branch changed, preserve it and report why. Treat already-deleted remote branches as success. Do not delete branches in contributors' forks unless the user specifically approved that repository and branch.
- Local deletion: ensure the branch is not checked out in any worktree. Use `git branch -d BRANCH` when ancestry permits. Squash/rebase merges may require `-D`; allow that only after the selected host confirms the PR merged at the recorded head and the local tip equals or is an ancestor of that original PR head. This proves the local branch has no additional commits outside the delivered work. Otherwise preserve it. Never force-delete based on a matching branch name, a closed PR, or the presence of a squash commit alone.
- Never delete the default branch, release/protected branches, unrelated branches, or their worktrees. Pre-existing implementation worktrees and this invocation's temporary worktrees use the same safety gates. Preserve dirty or in-use checkouts, additional unmerged commits, locks, and unknown host ownership. Use the host's supported lifecycle for managed worktrees and ordinary `git worktree remove` for unmanaged ones; never force removal or bypass a refusal.
- Fetch/prune again and verify the final branch, status, and `HEAD` versus the fetched default ref. Confirm each intended remote and local deletion. Do not create tags, releases, deployments, or notification messages as an incidental part of shipping.

## Finish the project’s release process

For “release this”, confirm the chosen version, the changelog’s dated release section, and delivery through the established release workflow. Ordinarily this is delivery to the remote default branch. With optional nightly support, the stable release must identify the exact tested published candidate commit, as defined in the reference. A project using only a manifest and changelog needs no further publishing. If the requested version is already delivered and its established release steps are complete, report it complete without another bump.

Only when explicitly requested or required by the established project release workflow:

- Follow the repository's tag naming convention and tag the exact delivered version commit. With nightly promotion, tag the recorded candidate source commit, not a later tracking commit. Confirm that an existing tag points to the intended commit; never move or overwrite a conflicting tag. Create and push a tag only when that step applies.
- Publish a release on the selected host only when that step applies and its release interface is available. Use the appropriate version tag and notes from the delivered changelog section. If there is no section, write notes from qualifying changes in the shipped diff. In either case, check the notes and any highlight against the [writing guide](../changelog/references/writing.md) before publishing. Do not include unrelated pending work in release notes. If the request requires a new tag, creating and pushing that tag is included.
- If automation owns the applicable tag/release step, verify its result instead of duplicating it. Confirm remote tags and published release URLs only for steps actually performed. On partial failure, report completed steps and resume without another version bump or duplicate release.

## Completion

Report the shipped version, merged PRs or directly pushed commit, deleted branches, and current branch/sync result. Report removed versus retained worktree paths with concrete reasons, including an active shipping worker's deferred cleanup receipt and how to resume it from outside that checkout. Note deferred version choices and include the release URL when published. For nightly promotion, include the candidate version, full source SHA, testing evidence, and any separate tracking commit. Explicitly list any preserved branch and its reason, pending queue item, or incomplete action. Keep successful results concise without omitting retained work.
