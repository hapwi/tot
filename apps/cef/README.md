# Chromium in Tot

Rune draws Chromium tabs in the Work area. The CEF engine runs in a separate
process. The desktop bridge uses the pinned hapwi/tot-browse crates. Private
sign-in and extension setup tabs stay out of agent inventory and captures.

## Engine selection

Packaged Mac builds include `Contents/Helpers/Tot Browser Engine.app`. Both
desktop build scripts use `package-mac.ts` to archive the exact source revision
in `vendor/browser-pane/UPSTREAM.json`, apply `mac-engine.patch` in a temporary
directory, assemble the pinned CEF distribution and sign the nested helpers.
The patch services AppKit input, allows the native authenticator chooser in
human tabs, handles 1Password's first-account return and waits for CEF startup
before launching extension verification. Agent-controlled tabs keep the
authenticator guard.

The Mac app checks the engine signature before starting it. A missing or
invalid engine fails closed. The signing team scopes the new browser profile
and the engine uses Tot's own Keychain item. Ad-hoc builds have a separate
development profile and do not use the signed build's cookie key. No build
migrates or deletes the previous publisher's profile.

Linux and unpackaged Cargo builds fetch the engine pinned in
`vendor/browser-pane/src/release.json` on first use. This requires network
access. These binaries do not include the Mac package adaptations. Tot Dev
uses a separate data root. Building with `--no-default-features` disables the embedded browser.

## Desktop integration checks

From `apps/rune`, run each case in a new process with a fresh directory.
For example, this loopback test exercises a provider redirect, a POST
callback, session cookies, a popup and HTTP authentication.

```sh
root="$(mktemp -d)"
TOT_BROWSER_TEST_ROOT="$root" TOT_RUNE_DEV_DIR="$root" \
  cargo test --locked --lib browser_redirect_workflow -- --ignored --nocapture
```

- `cef_managed_smoke` and `browser_agent_workflow` exercise Tot Browse actions,
  background work and a human decision in an agent tab.
- `browser_background_tabs_workflow` runs two local searches using the foreground
  tab’s test session and checks concurrent input, focus, history and cleanup.
- `browser_hidden_tabs_workflow` runs Tot Browse with Work closed and the chat
  composer focused.
- `browser_controls_workflow` checks site icons, address suggestions, zoom,
  the context menu, Find and mouse and keyboard history navigation.
- `browser_inline_workflow` uses a local Manifest V3 fixture to fill dummy fields.
- `browser_store_workflow` installs 1Password from the live Chrome Web Store,
  opens the sign-in page and replays the tab-close notification. It does not
  enter credentials. Use a separate disposable profile for a real account check.
- `ext_action_popup` and `ext_onboarding_tab` exercise a real toolbar popup and
  an extension-owned setup tab, respectively.

For the packaged Mac path, build the library test executable with the same
`TOT_MAC_BROWSER_TEAM` as the engine (`adhoc` for an isolated local check).
Stage it in a test app's `Contents/MacOS` beside the corresponding nested
engine under `Contents/Helpers`. Run the test executable there with the same
environment and arguments. In `browser_passkey_workflow`, click Cancel or
press Escape in the native chooser. In the extracted, patched engine directory
run `cargo test --locked --lib -- sign_in_callback_respects_owner only_the_owner_can_finish --test-threads=1`
to check the close request against the original tab owner and agent boundary.

When updating the engine, review the source and trust configuration, update
the platform metadata together and rerun the affected fixtures on both
desktop platforms.
