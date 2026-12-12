# Chromium in Tot

The default macOS and Linux Rune build uses the embedded CEF engine. Opening a web
page for the first time downloads the engine specified in
`vendor/browser-pane/src/release.json`. That first launch needs network access.
Tot checks the artifact against the pinned metadata before using it. macOS also
checks the publisher. The engine and browser data live outside the app bundle.
Tot Dev uses a separate data root. The previous standalone preview broker and
its environment variable are no longer needed.

Rune draws tab surfaces inside the Work area. The engine negotiates native frame
transport where supported and can fall back to software frames. The page runs
in a separate process. The browser does not attach to a personal Chrome profile.
The desktop agent bridge uses the pinned hapwi/tot-browse crates via the engine's
automation interface. Private sign-in disables agent access. The Linux WebKit
keyring integration is unavailable in Chromium.

## Desktop integration check

From apps/rune, set TOT_BROWSER_TEST_ROOT to an isolated, writable directory
and run `cargo test --locked --lib cef_managed_smoke -- --ignored --nocapture`.
This starts a loopback fixture with a button, text field and below-fold table.
It exercises the real browser engine and Tot Browse. It does not test GPU
presentation in a window or the packaged app's installer.

To update the engine, review the source and trust configuration and replace
the platform metadata together. Run the fixture on both desktop platforms
before changing the pinned version. For a compatibility build without Chromium
use `--no-default-features`.
