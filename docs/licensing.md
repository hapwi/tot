# Licensing and packaged notices

The root [MIT license](../LICENSE) covers Tot-owned code. It does not replace third-party terms or grant rights to trademarks.

| Package | Where to find notices |
| --- | --- |
| Tot source | Root `LICENSE`. The T3-derived backend retains `backend/LICENSE`. T3-derived client files, vendored components and third-party assets retain their own notices and attribution. |
| Web and bundled desktop interface | `LICENSE`, `LICENSE.t3`, and the Inter and Pierre Diffs notices under `assets/`. Pierre Diffs 1.6.4 is the interface dependency. The backend workspace's separate 1.5.2 pin is unchanged. |
| Linux and macOS desktop | `Tot-LICENSE.txt`, `T3-LICENSE.txt`, Electron and Chromium attribution, and the desktop source bundle's Inter and browser filter-list notices. The filter-list notice gives the exact Ghostery source revision and the EasyList and EasyPrivacy terms. |
| Bundled host | `LICENSE`, the vendored Hapstack and shadcn notices, Node and tailnet notices under `bin/`, and the web and Tot Chat notices inside their bundled directories. |
| Tot Chat runtime | `LICENSE` for Tot code, `LICENSE.upstream` for T3, `Claude-Agent-SDK-LICENSE.md`, and the notices retained with staged dependencies such as the Cursor SDK. |
| iOS | `LICENSE` and the existing T3, Inter, EnrichedMarkdown and md4c notices in the app's resources. |

These paths describe the packaging rules, not a complete third-party inventory or a release clearance.

## Provider SDKs

The backend packaging stages Cursor SDK 1.0.35 and is configured to bundle Claude Agent SDK 0.3.276 imports. Both published packages carry all-rights-reserved notices. The [Cursor terms](https://cursor.com/terms-of-service) and [Anthropic legal agreements](https://code.claude.com/docs/en/legal-and-compliance) do not establish that Tot can redistribute those SDK bytes. Access to an SDK or permission to build with it does not establish redistribution rights. Keeping the vendor notice does not grant those rights.
