---
name: changelog
description: Set up, update, review, and release a concise public changelog focused
  on meaningful product changes. Use for changelog entries, release notes, current
  or full-history changelog reviews, or when ship, Opening a PR, or Full send
  reaches a changelog step.
license: MIT
---

# Changelog

Write public changelogs and release notes for people who use the shipped product. Describe what changed under **New**, **Improved**, and **Fixed**, without instructions for readers, comparisons with other products, or stories about where the work came from. Read [the writing guide](references/writing.md) before writing or reviewing entries and release notes.

## Find the changelog

Look for an existing changelog before creating anything: `CHANGELOG.md`, `CHANGES.md`, `HISTORY.md`, `RELEASES.md`, or a changelog page the repository instructions name. In a monorepo, use the changelog of the package or app that changed, and the root one only when the project keeps a single shared log. Keep the existing file's layout and date format, using the writing guide's section headings for Unreleased and new releases. Never create a second changelog next to an established one.

## Set up

When a project has no changelog and the work is authorized to edit it, create `CHANGELOG.md` using the layout in the writing guide, with an empty `## Unreleased` section. Do not backfill old history unless asked. When asked to backfill, summarize past releases from the project's history in the same plain style, and mark anything you could not date.

To make every agent in the project keep the changelog, install [the project policy](assets/changelog-AGENTS.md) into the project's `AGENTS.md` following [policy setup](references/policy-setup.md). It installs only with the user's consent, keeps project customizations, and updates only its own marked block.

Setting up a changelog or its policy needs no entry of its own.

## Keep the project policy current

Every time this skill runs in a project, check the project's changelog policy first. Run the checker on the `AGENTS.md` that holds the policy (the repository root, or the app root in a monorepo):

```bash
node "<this skill's directory>/scripts/policy.mjs" <path/to/AGENTS.md> --update
```

Pass `--update` only when the current task may edit files. It prints one line:

- `current: vN`. Nothing to do.
- `updated: vN to vM`. The project had an unedited earlier Hapstack policy, and the checker replaced only that marked section. This is routine and needs no approval. Mention it in your report.
- `outdated: vN can update to vM`. Shown without `--update`. Report that an update is available.
- `customized: …`. Someone edited the section. Leave it as is. Show the user how their text differs from the latest template and offer the update; apply it only with their approval, keeping their project-specific rules.
- `missing: …`. The project has no policy. Install it only when the user asks or their Hapstack settings say to offer it, per [policy setup](references/policy-setup.md).
- `newer: …` or `malformed: …`. Leave the file alone and report the line.

## Add entries

1. Use the diff, PR, and original request to find what changes for users. Apply the writing guide's **What to include**. If nothing qualifies, skip the entry.
2. Write the entry per the writing guide under `## Unreleased`, in the right section.
3. If a related entry is already under Unreleased, update it rather than adding a near-duplicate. When a later change undoes or replaces an unreleased one, edit or remove the earlier entry so Unreleased describes the product as it will ship.
4. Put the entry in the same commit or PR as the change.

## Check the changelog

For "is our changelog up to date" or a next-release review:

1. Compare Unreleased with changes merged since the last release. Use the project's release tags or records to find the baseline. If you can't establish it, say what you couldn't verify.
2. Find missing qualifying changes and flag stale, duplicate, or low-value Unreleased entries. Check the section headings and that entries describe changes without telling readers what to do.
3. Propose additions, rewrites, merges, or removals. Apply them when the task authorizes edits to Unreleased. A currentness check does not authorize changing released entries.

## Review the full history

When asked to review the whole changelog, read every release and Unreleased.

1. Flag outdated wording, technical detail that hides a useful outcome, duplicates, and entries with no meaningful impact. Read each entry in the context of its release. A feature later removed or a migration that applied at the time is still valid history.
2. Group candidates by version. Identify each entry, explain why it qualifies for cleanup, and show replacement text for rewrites or merges. Propose removal only if nothing useful would be lost. Keep a repeated notice across versions if readers needed it each time. Use release records or the original changes to resolve uncertainty. Leave uncertain entries alone and say what you couldn't confirm.
3. Preserve every release heading, version, date, and order, and keep meaningful outcomes and historical notices in the releases where they applied. A review produces proposals. Edit published history in the changelog only if the user explicitly requests a rewrite, and keep edits within that scope.
4. [Check Unreleased](#check-the-changelog) separately. Report what the next release still needs even if no historical edits are authorized.

## Release

Ship owns the version choice. When a release is authorized:

1. Move only the shipped entries from Unreleased into a new section headed with the version and a `YYYY-MM-DD` date, newest first. Leave unrelated pending entries under Unreleased, and keep an empty Unreleased section.
2. Use **New**, **Improved**, and **Fixed** in that order, omitting empty sections.
3. Add a short highlight sentence only if it helps readers understand the release. If nothing qualifies, don't add filler.
4. Release notes for a forge or store use the same text as that section.

## Before you finish

Reread the entries and release notes you wrote or changed, including any highlight, as a user who has never seen the code. Apply the writing guide's test to each one. Report the changelog path and the entries added, changed, or proposed.
