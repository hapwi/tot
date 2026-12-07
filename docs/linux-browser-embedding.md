# Linux browser embedding

Tot embeds system WebKitGTK in the Work area. X11 and XWayland still use a native X child window. On supported native Wayland sessions, GTK owns the Tot window and WebKit widget. Rune renders the rest of the app on a GPU-backed subsurface on the same Wayland connection. The page is not captured as an image, and native WebKit input, profiles and page permissions stay with WebKit.

## Native Wayland startup and recovery

Before starting the GTK host, Tot checks for Wayland subsurfaces, presentation feedback, and a GPU swapchain that supports copying to a transparent surface. If the check fails, Tot starts the existing Rune window and **Tot Browser** companion. Sessions that advertise a touchscreen at launch also use the companion. In the isolated fixture, WebKitGTK 2.54.3 stopped processing mouse clicks after a compositor cancelled a touchscreen gesture. This reproduced in a plain GTK3 WebKit window without Tot. Keeping those sessions on the companion avoids introducing new cancellation cases when Rune covers a page. No display selection, profiles, or network settings change.

The presentation and input paths use the same clipping geometry. An event can reach the browser only where the latest layout and the last compositor-confirmed frame both expose it. Touch and touchpad gestures keep their original owner. If Rune covers a browser gesture in progress, GTK cancels it rather than delivering the rest underneath the cover.

If the drawable or GPU is lost after startup, Tot parks the browser widget while rebuilding the Rune surface. The WebKit view and profile stay alive. Tot reattaches it after the compositor confirms a frame. If the automatic attempts fail, use **Graphics unavailable. Retry**. Tot does not reopen the browser in a second window midway through the session.

Rune controls and the WebKit page are reachable from the GTK application's AT-SPI tree. Password autofill and floating pages remain unavailable on native Wayland. This change does not alter the existing X11 or XWayland policies.

## Why this architecture

A Winit surface cannot serve as a parent for a GTK widget that uses another Wayland connection. A transient window still counts as a second window. The GTK-owned Rune bridge avoids both problems. It uses locally maintained copies of the two pinned crates that own the necessary runtime and Unix accessibility interfaces. See [dependency provenance](../vendor/rune/UPSTREAM.json).

The read-only T3 Tot Checker reference at `57685580655809ce1c67c8cf0ae8350fede3188d` takes a similar ownership approach through Electron. `HostedBrowserWebview.tsx` uses a Chromium guest in the desktop renderer, and the main process requires a registered partition, sandboxing and context isolation. Tot retains system WebKitGTK instead of switching engines or sharing an Electron session.

The [original Wayland experiments](../test/fixtures/rune-wayland/README.md) record how this design was tested before the production host. They are kept for reproduction and are not used to build Tot.

## Verify on a private display

Use a development binary, a private compositor or X server, a private session bus, temporary XDG directories, and a separate `TOT_RUNE_BROWSER_DATA`. Seed a browser favorite pointing to a loopback test page with a labeled form. Use native input and record the form value and `event.isTrusted` on submit. Do not use a signed-in profile or an installed binary.

- On native Wayland, count the compositor's visible toplevels. Without a touchscreen seat, opening Work on the test page must leave one Tot toplevel. Check typing, Tab focus and wheel in the page, then open a Rune menu over the same region and repeat. The covered page must not receive those events.
- With Work closed, send both wheel notches and finger-axis scrolls at the bottom of a long transcript and at the top of an overflowing thread list. Check that the transcript moves toward earlier messages and the list reveals later threads. Reverse direction to return to the original boundaries.
- Advertise touchscreen capability for the fixture seat. Tot must select the companion before GTK starts. With `TOT_RUNE_GTK_FIXTURE_HOST_TOUCH=1` in a debug build, the hosted touch check can run separately. A touch started in the page and moved under Rune's menu must cancel. To requalify the platform, cancel an actual compositor touch in a standalone GTK3 WebKit view and verify the next native mouse click still reaches the document.
- Use a native AT-SPI client to activate Work and New browser tab, and find the labeled form under the same GTK application as the Rune controls. Close Work. The form must leave the accessible tree. Reopen Work and check that its value survived.
- Suppress `wp_presentation` in the fixture compositor. Check for the startup fallback before the GTK host activates, two toplevels once Work opens, and trusted input in **Tot Browser**.
- Set `TOT_RUNE_GTK_FIXTURE_LOSE_GPU` to a delay in milliseconds in a debug build. After the first trusted submission, wait for the device loss and replacement frame. The page must still contain the form value without another navigation and accept a second trusted submission. The toplevel count must stay one.
- Repeat the trusted submission on X11 and XWayland. Moving the pointer over Tot without clicking must not steal keyboard focus. Verify that Work closes with **Ctrl+E** and that the page cannot navigate to or open a local file. Check profile persistence using the same disposable profile across app launches.

The targeted WebKit regression exercises a background page, password-field redaction and recovery after terminating the WebKit page process.

```sh
cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib native_linux_browser_acts_on_a_background_page_and_recovers -- --ignored
```

Use the stock widget below in the same private Wayland compositor and session bus. Have the loopback page record trusted `pointerdown`, `touchstart` and `touchcancel` events. Start a touchscreen sequence on the page and cancel it with the compositor's `wl_touch.cancel`; a JavaScript event would not exercise the failing input path. In the failing setup a physical mouse click registered before cancellation, and none registered after it. Re-enable embedding for touchscreen seats only after repeating that sequence and the hosted occluder test on a supported WebKitGTK build.

```sh
cc apps/rune/fixtures/wayland-stock-webkit.c -o "$XDG_RUNTIME_DIR/stock-webkit" \
  $(pkg-config --cflags --libs gtk+-3.0 webkit2gtk-4.1)
GDK_BACKEND=wayland "$XDG_RUNTIME_DIR/stock-webkit" "$FIXTURE_URL"
```
