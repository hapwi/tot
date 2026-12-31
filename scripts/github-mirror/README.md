# How Tot reaches GitHub and Source

[TanStack Source](https://source.tanstack.com/@hapwi/tot) owns changes to Tot. [GitHub](https://github.com/hapwi/tot) builds the desktop packages and serves the downloads. The two forges share Git commits, but each stores its own release pages.

## Merged code

TanStack Source’s built-in GitHub sync keeps `main` in sync with `hapwi/tot` on GitHub. With `main` configured as a synced release branch, Source requires a linked GitHub PR for merges. GitHub Actions runs CI for linked PRs and reports results through sync. Run `src github-sync status` to check readiness and recent activity. If the two tips differ, investigate before starting a release.

## Stable releases

1. After approval for a specific version, verify that both `main` refs point to the approved commit. Run [Tot release](../../.github/workflows/release.yml) on GitHub as described in the [release policy](../../docs/release-policy.md). Stable always requires a separate, explicit publication request.
2. Record GitHub’s final immutable tag on Source at the identical commit as part of that release. Never move or recreate a conflicting tag.
3. The [Source release notes workflow](../../.github/workflows/stable.yml) runs on GitHub `main` hourly at minute 23 UTC. For immediate visibility, run it manually from `main` after the tag is present. It checks the latest published GitHub release, both tags, main ancestry and the Mac and Linux download metadata. A missing Source tag leaves the release pending.
4. Verify the entry on [Source](https://source.tanstack.com/@hapwi/tot/releases) and the files on [GitHub](https://github.com/hapwi/tot/releases/latest). The page carries the original date and notes, plus links to GitHub. Restrict the GitHub environment `source-release-notes` to `main` and set its `SOURCE_RELEASE_TOKEN` secret to a Source token scoped to `hapwi/tot` with `contents:write`. Only the release page POST uses this credential. The job never pushes Git refs.

The notes job starts after the existing `v2.30.2` entry. It skips unchanged and older versions and never edits a published entry. Drafts, prereleases and Latest snapshots stay out. A local `node scripts/github-mirror/stable.mjs` is read-only.

## PR checks

[CI](../../.github/workflows/ci.yml) runs on GitHub PRs, merge groups and pushes to `main`. Require the GitHub Actions job `ci/checks` on GitHub `main` before retiring the Source `ci/checks` requirement. Keep Source’s pull request requirement. Confirm the GitHub check appears in `src ci checks <number>` and passes on the current head. Source-only stacked branches receive GitHub checks when linked, including when retargeted to `main`.

Run [iOS simulator](../../.github/workflows/ios.yml) manually on the synced branch for iPhone or shared panel changes. The unsigned build needs an Apple silicon runner with Xcode 27.1 and the iOS 27 SDK. It remains outside the required Linux aggregate.
