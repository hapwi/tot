# How Tot reaches GitHub and Source

[TanStack Source](https://source.tanstack.com/@hapwi/tot) owns changes to Tot. [GitHub](https://github.com/hapwi/tot) builds the desktop packages and serves the downloads. The two forges share Git commits, but each stores its own release pages.

## Merged code

[Sync main from TanStack Source](../../.github/workflows/source-mirror.yml) runs on GitHub every 15 minutes and on manual dispatch. It compares the public Source tip with the GitHub revision before downloading history. If they differ, it fetches only Source `main`, checks ancestry and pushes a normal fast-forward to GitHub `main`. It never runs code from the fetched tree, copies feature branches, pushes tags or forces a ref. A divergent branch needs investigation.

Keep Source’s bidirectional GitHub sync disabled. The job uses the repository’s GitHub Actions token by default. If GitHub refuses a change to workflow files, a maintainer can configure `TOT_MIRROR_TOKEN` for this repository alone with **Contents** and **Workflows** write access. Check branch protections and the reported error before making any permission changes.

## Stable releases

1. After approval for a specific version, verify that both `main` refs point to the approved commit. Run [Tot release](../../.github/workflows/release.yml) on GitHub as described in the [release policy](../../docs/release-policy.md). Stable always requires a separate, explicit publication request.
2. Record GitHub’s final immutable tag on Source at the identical commit as part of that release. Never move or recreate a conflicting tag.
3. The [stable / notes workflow](../../.source/workflows/stable.ts) runs on protected Source `main` hourly at minute 23 UTC. For immediate visibility, run it manually from `main` after the tag is present. It checks the latest published GitHub release, both tags, main ancestry and the Mac and Linux download metadata. A missing Source tag leaves the release pending.
4. Verify the entry on [Source](https://source.tanstack.com/@hapwi/tot/releases) and the files on [GitHub](https://github.com/hapwi/tot/releases/latest). The page carries the original date and notes, plus links to GitHub. The Source job uses its protected run token only for the Source API. It has the tag permission required to publish notes but never writes Git refs.

The notes job starts after the existing `v2.30.2` entry. It skips unchanged and older versions and never edits a published entry. Drafts, prereleases and Latest snapshots stay out. A local `src ci run stable notes` is read-only.

## Moving off the old Linux timer

The previous timer only mirrored Git refs. For an existing installation, let it carry the first merged copy of the workflows to GitHub. Verify the hosted run on both forges, including a successful GitHub fast-forward, before disabling the old `tot-github-mirror.timer` with the machine owner’s approval. New installations need no timer. Local development uses [Tot Dev](../../docs/development.md).
