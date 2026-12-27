# Tot release policy

Development and the running installation are separate. Source edits, merges, builds, release tags, publication and downloads never authorize installing or activating a new host or client. Install and activate only when the user explicitly requests it. Preserve the running artifact, conversation and data until that approved update. Development builds must not overwrite paths used by running services or clients.

The user ended the alpha series and selected **0.1.0** as the first stable release. Future releases use stable SemVer `MAJOR.MINOR.PATCH`. Historical alpha versions, public tags and published releases keep their original identities. An unpublished draft retains its intended version across failed attempts.

## Version ownership

`package.json` is authoritative. The first alpha release is `0.4.0-alpha.1`; its verified delivery is recorded in `CHANGELOG.md`. The prior `0.4.0` label was an upcoming local review candidate, not a delivered stable release. Repository package history, local and remote tags, and GitHub releases contained no prior alpha counter when this candidate was prepared. The remote default branch reported `0.3.3` at that time.

Before selecting a later stable version, inspect the package, changelog, tags, published releases and drafts. Keep the intended version after a failed unpublished attempt. A source merge or failed build does not consume a version. Advance from a published version using patch for fixes, minor for compatible features and major for breaking changes, subject to explicit user choices. The new stable series supersedes the historical alpha series even though 0.1.0 compares numerically below 0.6.0-alpha.37.

Public tags remain immutable even when their release failed. Retry an existing tag only at its exact original commit. If corrected code requires a different commit, stop before changing the tag and report the conflict. Never move or delete a tag to reclaim a version, overwrite published assets, or recycle a previously published release by converting it to a draft. Historical failures remain traceable through their tags, drafts and workflow runs.

The installed alpha updater only recognizes alpha releases. The first stable installation requires the exact 0.1.0 installer or a separately authorized compatibility update; publishing alone cannot change installed updater code. Stable clients use the `latest-linux.yml` feed and update normally inside Tot. Never silently modify an installed app to bridge this transition.

iPhone remains on direct development builds with its own version and build sequence in `apps/native/Config/Base.xcconfig` (or the ignored local development override). Desktop release bumps do not change iPhone metadata or publish an iOS release. Prepare a new signed device build only when native changes require it; preserve the existing installed development build otherwise.

Keep these sources consistent when preparing a candidate:

- `package.json`. Bun lockfiles do not record the package version.
- The upcoming `CHANGELOG.md` label and current candidate examples in the installation/runtime documentation and README.
- Generated Tot Chat package/artifact metadata and MCP identities, which read the root package version.
- Desktop manifests, archive/checksum names and development Actions artifact names, which derive from that same version.

`bun.lock` currently has no root version field. Dependency versions, the frozen T3 runtime pins and Hapstack's own version/update rules are independent. Do not relabel or upgrade them to match Tot.

## Development and delivery

Run Stable release builds in the [manual GitHub Actions workflow](../.github/workflows/release.yml). Local builds are for [Tot Dev](development.md) and development checks. The [private-era release process](local-releases.md) is historical. Opening, updating or merging a pull request does not start it. A manual run with `releaseTag` blank validates packages without publication. Supplying `releaseTag` explicitly requests publication of that exact version from `main` and requires existing release authorization. Do not combine publication with `verifyMacVersion`. Focused local checks still apply to development changes.

Restrict the GitHub Actions `release-signing` environment to the exact `main` branch, with no tag rules. Put the Developer ID, notarization, and optional passkey provisioning credentials there, along with `TOT_RELEASES_TOKEN` for the official downloads mirror. Do not put those credentials in repository-wide secrets or the `build-validation` environment. Unsigned validation and published-package verification do not use the signing environment.

Mac signing uses `TOT_MAC_CERTIFICATE_P12`, `TOT_MAC_CERTIFICATE_PASSWORD`, `TOT_NOTARY_KEY_P8`, `TOT_NOTARY_KEY_ID` and `TOT_NOTARY_ISSUER` in that environment. After updating Mac signing secrets, run **Actions → Tot Mac signing preflight → Run workflow** on `main`. It uses the same Developer ID import as Stable and Latest, signs a temporary executable, and checks that Apple accepts the notarization credentials without submitting anything. It does not build Tot, upload artifacts, or publish. Use the full Latest signing-only run to verify Tot packaging, notarization, and native startup.

The [Latest snapshot workflow](desktop-update-channels.md#building-latest-snapshots) runs separately from Stable. It checks `main` every 30 minutes and waits at least six hours after the previous public Latest publication before starting automatic builds for a new commit. It stages signed artifacts in GitHub Actions and can publish to the protected Latest feed when enabled. It never releases Stable or installs anything.

For new authorized Actions releases, use the manual `releaseTag` path so the final tag is created only after both platforms pass packaging, asset verification and isolated startup. Preparation creates or reuses the exact unpublished draft without creating a tag. A corrected-source retry uses the same package version and draft ID, records source commits and workflow attempts in its notes, and clears stale draft assets before rebuilding both platforms. Uploads address the exact draft ID and reject stale source attempts. GitHub release jobs serialize by version. Only a manual run from `main` with `releaseTag` set can request official signing and publication. Tag pushes do not start the workflow. Rerun a transient failure at its original commit, or start a new authorized run from corrected `main` without bumping the candidate. A final tag created immediately before a failed publication pins that source; retry at the same commit.

Before dispatching a release, verify the GitHub mirror and Source both have the approved commit at `main`. GitHub Actions still creates the final stable tag after validation. As part of the authorized release, once that tag exists (even if publication then fails), verify it resolves to the approved commit and copy the exact tag to Source as an admin. Fetch only that tag from `github` and push it to `origin` without force. Stop on any conflict. Leave two-way sync disabled.

After publication, verify the stable version on both forges. The [hosted sync jobs](../scripts/github-mirror/README.md) copy merged code to GitHub and link new stable downloads from Source. The Source job waits for the matching tag, checks the published assets and creates only the release page. It cannot approve, build or publish a new version on GitHub. Run it manually on protected Source `main` for an immediate update or let the hourly check pick it up.

The historical `v0.5.1` attempt failed packaged startup in workflow run `41401807119`. Its public tag points to `29796832832366a6678e6b09cc8727fc0c21e075`, and draft `431143302` contains only the installer. Preserve those identities. The existing `0.5.2` candidate is unchanged by this retry-policy correction. No retry, publication, installation or activation is authorized by this record.

Keep pending changes under Unreleased without a release date or shipment claim. A version in metadata, a successful build, a private review download or a development Actions artifact is not a shipped release. The private `development` channel remains bound to an exact source commit and workflow run. It does not feed Latest. [Desktop update channels](desktop-update-channels.md) defines how the separate Latest track stages signed main snapshots, with no package version bump or GitHub release. Distribution requires separate authorization and an available verified package for the target platform.

Shipping still requires the user's instruction for the intended scope. Release policy grants no authority to ship, publish, deploy, install or restart services. Follow the existing manifest/changelog delivery flow and verify the exact delivered commit and package version before recording a dated entry or shipment receipt. Tags and host releases are separate steps only when explicitly authorized or required by the established release process. Authorized GitHub Releases retain the full `vMAJOR.MINOR.PATCH` tag and matching asset names, but publish with GitHub's prerelease flag disabled. Mark the newly published release as Latest. Retain support for historical alpha artifacts without selecting them over a stable release.

Preserve historical changelog entries, published versions, private review download identities and verified shipment receipts exactly as recorded. Receipt verification must continue to accept historical stable versions and other connected projects' versions as well as Tot alpha versions. Never manufacture a receipt or mark a local candidate shipped. Installers continue to select an exact requested version and verify matching assets without a latest-version fallback. Installed runtime identity remains the identity of the running artifact until an independently authorized update.
