# How Tot reaches GitHub and Source

[TanStack Source](https://source.tanstack.com/@hapwi/tot) owns changes to Tot. [GitHub](https://github.com/hapwi/tot) builds the desktop packages and serves the downloads. The two forges share Git commits, but each stores its own release pages.

## Merged code

TanStack Source’s built-in GitHub sync keeps `main` in sync with `hapwi/tot` on GitHub. With `main` configured as a synced release branch, Source requires a linked GitHub PR for merges. Development CI runs on Source. Run `src github-sync status` to check readiness and recent activity. If the two tips differ, investigate before starting a release.

## Stable releases

1. After approval for a specific version, verify that both `main` refs point to the approved commit. Run [Tot release](../../.github/workflows/release.yml) on GitHub as described in the [release policy](../../docs/release-policy.md). Stable always requires a separate, explicit publication request.
2. Record GitHub’s final immutable tag on Source at the identical commit as part of that release. Never move or recreate a conflicting tag.
3. The [stable / notes workflow](../../.source/workflows/stable.ts) runs on protected Source `main` hourly at minute 23 UTC. For immediate visibility, run it manually from `main` after the tag is present. It checks the latest published GitHub release, both tags, main ancestry and the Mac and Linux download metadata. A missing Source tag leaves the release pending.
4. Verify the entry on [Source](https://source.tanstack.com/@hapwi/tot/releases) and the files on [GitHub](https://github.com/hapwi/tot/releases/latest). The page carries the original date and notes, plus links to GitHub. The Source job uses its protected run token only for the Source API. It has the tag permission required to publish notes but never writes Git refs.

The notes job starts after the existing `v2.30.2` entry. It skips unchanged and older versions and never edits a published entry. Drafts, prereleases and Latest snapshots stay out. A local `src ci run stable notes` is read-only.

## PR checks

Source aggregates the desktop, host, packaging and transport jobs in `ci/checks`.
For iPhone changes or shared Rune and panel changes, check out the exact Source
PR head on an Apple silicon Mac with Xcode 27.1 and the
[simulator Rust target](../../apps/native/README.md#development). Run
`src ci run ios simulator` in that checkout. This unsigned build is manual
and outside the aggregate until Source provides macOS runners.
