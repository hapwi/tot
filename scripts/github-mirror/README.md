# How Tot reaches GitHub and Source

[TanStack Source](https://source.tanstack.com/@hapwi/tot) owns changes to Tot. [GitHub](https://github.com/hapwi/tot) builds the desktop packages and serves the downloads. The two forges share Git commits, but each stores its own release pages.

## Merged code

TanStack Source’s built-in GitHub sync keeps `main` in sync with `hapwi/tot` on GitHub. Run `src github-sync status` to check readiness and recent activity. If the two tips differ, investigate before starting a release.

## Stable releases

1. After approval for a specific version, verify that both `main` refs point to the approved commit. Run [Tot release](../../.github/workflows/release.yml) on GitHub as described in the [release policy](../../docs/release-policy.md). Stable always requires a separate, explicit publication request.
2. Record GitHub’s final immutable tag on Source at the identical commit as part of that release. Never move or recreate a conflicting tag.
3. The [stable / notes workflow](../../.source/workflows/stable.ts) runs on protected Source `main` hourly at minute 23 UTC. For immediate visibility, run it manually from `main` after the tag is present. It checks the latest published GitHub release, both tags, main ancestry and the Mac and Linux download metadata. A missing Source tag leaves the release pending.
4. Verify the entry on [Source](https://source.tanstack.com/@hapwi/tot/releases) and the files on [GitHub](https://github.com/hapwi/tot/releases/latest). The page carries the original date and notes, plus links to GitHub. The Source job uses its protected run token only for the Source API. It has the tag permission required to publish notes but never writes Git refs.

The notes job starts after the existing `v2.30.2` entry. It skips unchanged and older versions and never edits a published entry. Drafts, prereleases and Latest snapshots stay out. A local `src ci run stable notes` is read-only.

## PR checks

Source aggregates the desktop, host, packaging and transport jobs in `ci/checks`.
Once the workflow is on main and open PRs have the new check, the branch rule
for the current PR-only policy is `src ci rule set main --require-pull --check ci/checks`.
This command replaces the whole rule. Check `src ci rule list` first and preserve any additional protections.

Source's macOS fleet is unavailable. For changes to the iPhone app or its shared
Rune and panel inputs, run **iOS simulator check** on GitHub Actions from main
with the full reviewed Source head SHA. Confirm that exact revision passed
before merging. The mirror receives no PR events, so this check is manual and
is outside `ci/checks`. It requires an Apple silicon runner with Xcode 27.1.
