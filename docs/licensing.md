# Licensing and packaged notices

The root [MIT license](../LICENSE) covers Tot-owned code. It does not replace third-party terms or grant rights to trademarks.

| Package | Where to find notices |
| --- | --- |
| Tot source | Root `LICENSE`. The T3-derived backend retains `backend/LICENSE`. T3-derived client files, vendored components and third-party assets retain their own notices and attribution. |
| Web and bundled desktop interface | `LICENSE`, `LICENSE.t3`, the Inter and Pierre Diffs notices under `assets/`, and PDF.js and its asset notices under `licenses/pdfjs-dist/`. Pierre Diffs 1.6.4 is the interface dependency. The backend workspace's separate 1.5.2 pin is unchanged. |
| Linux and macOS desktop | `Tot-LICENSE.txt`, `T3-LICENSE.txt`, the native app’s Rune, Rust dependency and font notices in `Rune-NOTICES.txt`, and the bundled host’s notices. The filter-list notice gives the exact Ghostery source revision and the EasyList and EasyPrivacy terms. |
| Bundled host | `LICENSE`, the vendored Hapstack and shadcn notices, Node and tailnet notices under `bin/`, and the web and Tot Chat notices inside their bundled directories. |
| Tot Chat runtime | `LICENSE` for Tot code, `LICENSE.upstream` for T3, `Claude-Agent-SDK-LICENSE.md`, and the notices retained with staged dependencies such as the Cursor SDK. |
| iOS | `LICENSE` and the existing T3, Inter, EnrichedMarkdown and md4c notices in the app's resources. |

These paths describe the packaging rules, not a complete third-party inventory or a release clearance.

Optional local Linux browser-media AppImages carry their own notices and corresponding source.
See [Linux browser media](linux-browser-media.md#distribution) for the codec rights boundary.

## Provider SDKs

Tot obtains both SDKs from the frozen backend pnpm graph. The T3 reference at `c7de676dea6b165ea863fb12762c8cee9ca5f966` uses newer versions and installs production externals into its desktop staging areas. T3 also patches its Cursor SDK. Neither T3's packaging nor its patch establishes rights for Tot.

| SDK | Tot and T3 packaging | What requires it |
| --- | --- | --- |
| Cursor | Tot stages 1.0.35, its lazy-loaded modules, and the matching native helper package outside the bundle. T3 stages 1.5.2 as an external and puts the helpers outside its Electron archive. | The Cursor adapter loads the SDK at module import for auth, model discovery, local agent runs, and SQLite-backed sessions. Removing those bytes without changing the loading boundary can prevent the server from starting. A Cursor CLI path does not satisfy the current adapter. |
| Claude Agent | Tot is configured to inline 0.3.276. T3 inlines 0.3.321. Both omit the SDK's optional native Claude Code packages and use a separately installed `claude` executable. | The SDK drives streamed turns, permissions, and MCP registration. The history worker uses it to read and fork sessions. The executable path answers where to find Claude Code, not where to find the SDK. |

The installed SDK notices reserve all rights and refer to vendor terms. [Cursor's terms](https://cursor.com/terms-of-service) grant limited use and reserve rights not granted. The [Claude Code terms and guidance](https://code.claude.com/docs/en/legal-and-compliance) describe conditional use of the unmodified Claude Code executable and distinguish direct user sign-in from third-party credential handling. Neither public source establishes that Tot may repackage the corresponding SDK for this distribution.

The owner requested this review to prepare for opening Tot to the public. The hold applies to making the source public or distributing builds to a new audience. Continue development and owner-authorized releases in the existing private repository through the normal release process. Keep the packaged notices in those builds.

Before public distribution, obtain written permission covering the exact packages and platforms, or design an opt-in provider path that loads vendor-installed SDKs and never copies them into Tot artifacts. Preserve the external Cursor modules and use the user-installed, unmodified Claude Code executable. Before adopting that design, confirm the permitted authentication flow and test provider availability, sessions, and permissions with and without the SDKs. Neither installing a CLI alone nor copying T3's packaging solves the SDK rights question.

## Before opening the project to the public

The notices above do not cover every inlined dependency. T3's web build generates a third-party inventory, but Tot's build does not use it. Build the inventory from Tot's actual bundles and staged packages, then verify the notices in each final artifact. Confirm the rights to license contributor code and use product and vendor marks. Review the proposed public source separately for private data in Git history.
