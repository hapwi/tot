# README image provenance

All three product screenshots are **staged demonstrations with fictional content**, rendered from [demo.html](demo.html). They replace the earlier real-data captures. No real conversation messages, task requests, project names, file contents, branch names, hostnames, paths or account data are used. Juniper Notes, its task, worker metadata, progress, timings, completion evidence and code are purpose-written examples. They are not records of executed work or proof of runtime behavior.

## Design and isolation

The static demo follows the existing light-theme tokens and typography in `web/src/index.css`, the centered companion and chat/composer proportions, the station structure in `web/src/components/workbench/work-assignment.tsx`, and the Files/Changes work-area controls. It is a documentation fixture, not the running application or an implementation of its backend. The evolving client/harness is not represented as shipped.

The demo has no API imports, credentials, network requests, backend connection, storage access or message submission. Its only script switches between three fixed scenes via the URL fragment. A content policy blocks network connections. All displayed controls are static; the URL fragment selects the scene without adding navigation to the app UI. The demo was rendered with the supported `html_preview` facility, at 1080 × 660 pixels, in light appearance. Scene selection was fixed before each capture. No live conversation or installed service was changed. Captures were not composited or retouched.

The current Pebble app artwork is copied byte-for-byte from `public/assets/pwa/tot-v3-512.png` in main at `c62a3893c4ed3b7c1fba6d7bc65fcc269ff2c54a` as [tot-pebble.png](tot-pebble.png). The current `desktop/icon.png` was also inspected and shows the same mascot. The README and demo reuse the app icon's existing face and background; no new art was generated. Current source defaults to Pebble in `src/shared/companion.ts`. The live companion draws its face over `tot-pebble-body-v2.webp` through `web/src/lib/companion.ts` and `web/src/components/companion.tsx`.

This refresh preserves all fictional scene content and replaces the retired mascot. The Changes tab label is updated to Changelog. The fixture illustrates a workflow rather than reproducing every current control or task-detail layout. Desktop captures use 1080 × 660 pixels. All three scenes and the review document were also inspected at 390 pixels wide. Mobile task content expands vertically and diff lines wrap. Screenshot hashes below identify this refresh. The README review artifact uses absolute local image paths rather than embedded image data.

## Screens

- [tot-conversation.png](tot-conversation.png): fictional request to clarify a notes app’s empty state, Tot’s response, a worker reference and compact activity.
- [tot-assignment.png](tot-assignment.png): the same fictional assignment, with staged completion evidence and no recorded PR or release.
- [tot-changes.png](tot-changes.png): a purpose-written component diff for that fictional empty state.

On-image staging labels and demo navigation are omitted; this separate provenance records the fictional content. Every retained screenshot, the brand mark, captions and this provenance were inspected for real messages and private data. Images are self-contained PNGs; they do not depend on private URLs. Open `demo.html#conversation`, `demo.html#assignment` or `demo.html#changes` to inspect the source scenes.

## Image identity

- `tot-pebble.png` SHA-256: `da2aa694af306764b235577dc793f876e89e57d5c6d508684ea46bc638e0fab8`.
- `tot-conversation.png` SHA-256: `453fa5da49946c612e659f291166a856c9ab85bd462f529285f0a0e1b589ddec`.
- `tot-assignment.png` SHA-256: `57bf7e0fb08c2376ecc661a574c4608563ea6c74e2880896f12a3da16bb572b7`.
- `tot-changes.png` SHA-256: `7d7683b0c4deed43b9e783effee9dde7d0b21a55204f961af86dded00303d4f7`.
