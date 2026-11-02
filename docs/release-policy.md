# Tot release policy

Development and the running installation are separate. Source edits, merges, builds, release tags, publication and downloads never authorize installing or activating a new host or client. Install and activate only when the user explicitly requests it. Preserve the running artifact, conversation and data until that approved update. Development builds must not overwrite paths used by running services or clients.

The user ended the alpha series and selected **0.1.0** as the first stable release. Future releases use stable SemVer `MAJOR.MINOR.PATCH`. Historical alpha versions and unpublished drafts keep their original identities; do not relabel or reuse them.

## Version ownership

`package.json` is authoritative. The first alpha release is `0.4.0-alpha.1`; its verified delivery is recorded in `CHANGELOG.md`. The prior `0.4.0` label was an upcoming local review candidate, not a delivered stable release. Repository package history, local and remote tags, and GitHub releases contained no prior alpha counter when this candidate was prepared. The remote default branch reported `0.3.3` at that time.

Before selecting a later stable version, inspect the package, changelog, tags, published releases and drafts. Never reuse a reserved or published version. Reuse an unshipped candidate for continued preparation. Choose patch for fixes, minor for compatible features and major for breaking changes, subject to explicit user choices. The new stable series supersedes the historical alpha series even though 0.1.0 compares numerically below 0.6.0-alpha.37.

The installed alpha updater only recognizes alpha releases. The first stable installation requires the exact 0.1.0 installer or a separately authorized compatibility update; publishing alone cannot change installed updater code. Stable clients use the `latest-linux.yml` feed and update normally inside Tot. Never silently modify an installed app to bridge this transition.

iPhone remains on direct development builds with its own version and build sequence in `apps/native/Config/Base.xcconfig` (or the ignored local development override). Desktop release bumps do not change iPhone metadata or publish an iOS release. Prepare a new signed device build only when native changes require it; preserve the existing installed development build otherwise.

Keep these sources consistent when preparing a candidate:

- `package.json`, the root and root-package versions in `package-lock.json`, and `desktop/package.json`.
- The upcoming `CHANGELOG.md` label and current candidate examples in the installation/runtime documentation and README.
- Generated Tot Chat package/artifact metadata and MCP identities, which read the root package version.
- Desktop manifests, archive/checksum names and development Actions artifact names, which derive from that same version.

`bun.lock` currently has no root version field. Dependency versions, the frozen T3 runtime pins and Hapstack's own version/update rules are independent. Do not relabel or upgrade them to match Tot.

## Development and delivery

Release packaging runs only when an authorized `vMAJOR.MINOR.PATCH` tag is pushed or someone explicitly starts a manual validation run. Opening, updating or merging a normal pull request does not run the Linux/Mac release workflow. Manual validation does not publish a release; publication remains restricted to the matching release-tag push. Focused local checks still apply to development changes.

Keep pending changes under Unreleased without a release date or shipment claim. A version in metadata, a successful build, a private review download or a development Actions artifact is not a shipped release. The development channel continues to identify an exact source commit and workflow run. Its `development` channel value and existing private branch restriction remain unchanged.

Shipping still requires the user's instruction for the intended scope. Release policy grants no authority to ship, publish, deploy, install or restart services. Follow the existing manifest/changelog delivery flow and verify the exact delivered commit and package version before recording a dated entry or shipment receipt. Tags and host releases are separate steps only when explicitly authorized or required by the established release process. Authorized GitHub Releases retain the full `vMAJOR.MINOR.PATCH` tag and matching asset names, but publish with GitHub's prerelease flag disabled. Mark the newly published release as Latest. Retain support for historical alpha artifacts without selecting them over a stable release.

Preserve historical changelog entries, published versions, private review download identities and verified shipment receipts exactly as recorded. Receipt verification must continue to accept historical stable versions and other connected projects' versions as well as Tot alpha versions. Never manufacture a receipt or mark a local candidate shipped. Installers continue to select an exact requested version and verify matching assets without a latest-version fallback. Installed runtime identity remains the identity of the running artifact until an independently authorized update.
