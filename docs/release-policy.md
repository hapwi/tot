# Tot release policy

Development and the running installation are separate. Source edits, merges, builds, release tags, publication and downloads never authorize installing or activating a new host or client. Install and activate only when the user explicitly requests it. Preserve the running artifact, conversation and data until that approved update. Development builds must not overwrite paths used by running services or clients.

All future Tot releases are alpha releases until the user changes this policy. Use valid SemVer `BASE-alpha.N`, where `BASE` is `MAJOR.MINOR.PATCH` and `N` is a positive integer without leading zeros. Do not default to a stable, beta, RC or nightly version.

## Version ownership

`package.json` is authoritative. The first alpha release is `0.4.0-alpha.1`; its verified delivery is recorded in `CHANGELOG.md`. The prior `0.4.0` label was an upcoming local review candidate, not a delivered stable release. Repository package history, local and remote tags, and GitHub releases contained no prior alpha counter when this candidate was prepared. The remote default branch reported `0.3.3` at that time.

Before selecting a later version, inspect the current candidate, package history, changelog, local and remote tags, host releases including drafts/prereleases, and any verified delivery records. For the same base, choose the next unused alpha counter after the highest reserved or delivered counter. For a new base with no prior alpha, start at `alpha.1`. Never reuse a published version. Reuse the current unshipped candidate for continued development and retries; a development commit or snapshot alone does not bump it. A change of base follows the requested scope and any explicit user version choice.

Keep these sources consistent when preparing a candidate:

- `package.json`, the root and root-package versions in `package-lock.json`, and `desktop/package.json`.
- The upcoming `CHANGELOG.md` label and current candidate examples in the installation/runtime documentation and README.
- Generated Tot Chat package/artifact metadata and MCP identities, which read the root package version.
- Desktop manifests, archive/checksum names and development Actions artifact names, which derive from that same version.

`bun.lock` currently has no root version field. Dependency versions, the frozen T3 runtime pins and Hapstack's own version/update rules are independent. Do not relabel or upgrade them to match Tot.

## Development and delivery

Release packaging runs only when an authorized `vBASE-alpha.N` tag is pushed or someone explicitly starts a manual validation run. Opening, updating or merging a normal pull request does not run the Linux/Mac release workflow. Manual validation does not publish a release; publication remains restricted to the matching release-tag push. Focused local checks still apply to development changes.

Keep pending changes under Unreleased without a release date or shipment claim. An alpha version in metadata, a successful build, a private review download or a development Actions artifact is not a shipped release. The development channel continues to identify an exact source commit and workflow run. Its `development` channel value and existing private branch restriction remain unchanged.

Shipping still requires the user's instruction for the intended scope. Alpha policy grants no authority to ship, publish, deploy, install or restart services. Follow the existing manifest/changelog delivery flow and verify the exact delivered commit and package version before recording a dated entry or shipment receipt. Tags and host releases are separate steps only when explicitly authorized or required by the established release process. Authorized GitHub Releases retain the full `vBASE-alpha.N` tag and matching asset names, but publish with GitHub's prerelease flag disabled. Mark the newly published release as Latest. The alpha version name and GitHub's prerelease flag are separate choices.

Preserve historical changelog entries, published versions, private review download identities and verified shipment receipts exactly as recorded. Receipt verification must continue to accept historical stable versions and other connected projects' versions as well as Tot alpha versions. Never manufacture a receipt or mark a local candidate shipped. Installers continue to select an exact requested version and verify matching assets without a latest-version fallback. Installed runtime identity remains the identity of the running artifact until an independently authorized update.
