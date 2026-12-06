# Linux browser embedding

Tot embeds WebKitGTK in the Rune window on X11 and XWayland. The page is a real X child with native keyboard and pointer input. It is not a screenshot or a remote stream. Native Wayland keeps the same WebKit browser in a separate GTK window named **Tot Browser**. Both modes use the existing device-local browser profile and keep the tab, site data, and control binding on the same device. Display selection and network settings are unchanged.

## Why Wayland differs

Rune owns its top-level window through Winit. Wry can create an X11 child for Rune, but its Wayland API builds WebKit inside a GTK container. GTK and Winit open their own connections to the Wayland compositor. A surface ID from one connection cannot be used as a subsurface parent on the other. A transient window can be associated with a parent, but it is still a separate window.

T3 Tot Checker (`c127d26b49`) has a different boundary. `HostedBrowserWebview.tsx` places an Electron `<webview>` inside the app's own Chromium renderer. `DesktopWindow.ts` requires a registered browser partition, a sandbox, and context isolation for that guest. This keeps the page inside the application without importing a foreign toolkit window. Copying that design into Rune would require changing the app window or browser engine and would not reuse Tot's WebKit profiles.

The GTK-owned proof of concept showed that WebKit can embed when GTK owns the window. It did not show that GTK can host Rune's window, input, and accessibility tree. A GTK-owned Rune backend would need its own keyboard, IME, drag and drop, accessibility, and scaling verification. Rendering offscreen and forwarding input would also need to replace native widget behavior, so Tot does not use that approach.

References are [Wry 0.58 child view support](https://docs.rs/wry/0.58.0/wry/struct.WebViewBuilder.html#method.build_as_child), [the Wayland core protocol](https://wayland.freedesktop.org/docs/html/apa.html), and [Electron's guest view](https://www.electronjs.org/docs/latest/api/webview-tag).

## Reproduce on a private display

Start a development build on an isolated X server or headless compositor. Give each run temporary XDG directories and a separate `TOT_RUNE_BROWSER_DATA` directory. Use a loopback page with a labeled text field and a form that reports its value and `event.isTrusted`. Do not use an installed Tot binary or a signed-in profile.

- On X11 and XWayland, open the page in Work, click the text field, then move the pointer over Tot's sidebar without clicking. Type and press Enter. The page should receive a trusted submission. Click in the Tot composer and confirm that subsequent text appears there. Return to the page and press **Ctrl+E**. Confirm that Work closes and Tot receives keyboard input.
- On native Wayland, open the same page and confirm the compositor lists two separate top-level windows. Tile the windows side by side at 2× scale and set the browser window to 360 logical pixels wide. Compare the page's `innerWidth` with the compositor's window width. Type and submit using native input, then close Work and confirm that the companion hides.
- Run the ignored WebKit background-page regression on an isolated display. It checks semantic observations and actions, password-field redaction, background visibility, and recovery after terminating the WebKit page process.

```sh
cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib native_linux_browser_acts_on_a_background_page_and_recovers -- --ignored
```

On isolated Sway 1.12 with WebKitGTK 2.54.3, the embedded XWayland page accepted trusted input at display scales of 1× and 1.5×. At 2× on native Wayland, the narrower toolbar reduced the clipped 580px page layout to 360px, matching the width allotted by the compositor. Xvfb also accepted trusted input in the X11 child with the pointer over Rune.

These checks do not establish screen-reader, IME, mixed-DPI, or compositor parity. The T3 Tot Checker comparison is a source comparison, not a runtime acceptance result for Electron.
