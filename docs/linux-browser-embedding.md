# Linux browser embedding

Tot embeds WebKitGTK in the Rune window on X11 and XWayland. The page is a real X child with native keyboard and pointer input. It is not a screenshot or a remote stream. Native Wayland keeps the same WebKit browser in a separate GTK window named **Tot Browser**. Both modes use the existing device-local browser profile and keep the tab, site data, and control binding on the same device. Display selection and network settings are unchanged.

## Why Wayland differs

Rune owns its top-level window through Winit. Wry can create an X11 child for Rune, but its Wayland API builds WebKit inside a GTK container. GTK and Winit open their own connections to the Wayland compositor. A surface ID from one connection cannot be used as a subsurface parent on the other. A transient window can be associated with a parent, but it is still a separate window.

T3 Tot Checker (`5768558065`) has a different boundary. `apps/web/src/browser/HostedBrowserWebview.tsx` places an Electron `<webview>` inside the app's Chromium renderer. `apps/desktop/src/window/DesktopWindow.ts` requires a registered browser partition, a sandbox, and context isolation. `apps/desktop/src/preview/BrowserSession.ts` owns session permissions. The transferable design is one window owner with a separately governed web guest. Electron's guest and Chromium profile cannot replace Wry and Tot's stored WebKit profile in place.

## A GTK owner can host the Rune renderer

On the same Wayland connection, Sway accepted a fresh surface as a child of a GTK toplevel. The same request failed with `wl_subcompositor.bad_surface` when the proposed child already had its own toplevel role. Sharing a connection is necessary but cannot reparent an existing Winit toplevel. [XDG foreign](https://wayland.app/protocols/xdg-foreign-unstable-v2) adds a transient relationship, not in-window layout.

The [GTK and Rune fixture](../test/fixtures/rune-wayland/README.md) goes beyond hosting WebKit alone. GTK owns one xdg-shell window, its native WebKit widget, and the input region for a Rune pane. A fresh child surface on GTK's own connection presents actual Rune output using Vulkan. No CPU image readback is needed. At 2×, the compositor counted one window and WebKit reported a 410 CSS pixel viewport at device pixel ratio 2. Compositor keyboard input submitted text in Rune, then in WebKit with `isTrusted=true`, then in Rune again after a click. Switching to 1× resized the Rune swapchain from 620×950 to 310×950 device pixels. The test window closed cleanly.

The [pinned Rune platform](https://github.com/anomalyco/rune/blob/e598e8f9b29460df2595942e1da8cd5388531740/crates/rune/src/platform.rs) does not expose its native embed host on Linux. Its public `Runtime` can render a new view into a host-owned pane, as the fixture demonstrates. It cannot consume the existing Tot `App<State>` and retain its startup, request queue, window hooks, and OS integration. Rune's [iOS driver](https://github.com/anomalyco/rune/blob/e598e8f9b29460df2595942e1da8cd5388531740/crates/rune/src/platform/ios/driver.rs) shows how to retain those pieces instead of rebuilding the app from a view function.

## Production integration remains open

The [full-app experiment](../test/fixtures/rune-wayland/full-app/README.md) consumed the real `App<State>` and ran Tot's startup, state updates, and browser engine in one GTK toplevel. The page accepted trusted keyboard input in the existing Work slot. The Rune composer accepted input after the page, and the page could regain focus. The host queues GTK input and defers browser commands to the GTK idle loop. Running those commands synchronously during Rune drawing caused a reentrant borrow abort on focus changes.

With the pinned AccessKit Unix adapter, libatspi saw two application roots even though Sway counted one window. WebKit was in GTK's tree and Tot's controls were in Rune's separate tree. The stock Rune root rejected `org.a11y.atspi.Socket.Embedded` with `UnknownInterface`. A local AccessKit patch omitted the second desktop registration and exposed a plug under GTK's [AtkSocket](https://docs.gtk.org/atk/class.Socket.html). Libatspi invoked **Work area** and **New browser tab** in Rune and reached the WebKit form entry through the same application root. Hiding the widget alone left the invisible entry marked visible and focused. Detaching the hidden slot removed that entry without dropping the WebView or its context. On reopening, the same field value submitted with a trusted Enter and the loopback server still counted one navigation. This does not establish focus announcements, text navigation, bounds, or correct behavior when the tree is replaced.

The full-app experiment also presented Rune through a transparent GPU subsurface. At 1× and 2×, the compositor counted one toplevel and Libatspi counted one application. The initial GTK input masks were unsafe to adopt. One lost the click on Tot's menu, and another let a trusted click reach the page behind that menu. The revised host derives GPU transparency and GTK capture-phase hit tests from the same browser region and Tot cutouts. At both scales, clicking the visible **Find in page** menu row opened Rune's Find field without a new page pointer event. An uncovered page field still received a trusted click and submitted with a trusted Enter.

The dependency boundary is a supported Linux entry point that consumes `App<State>` with a host-owned drawable, and an AccessKit Unix registration that attaches to a supplied AT-SPI owner instead of registering a second root. At upstream Rune revision [`70c5c966`](https://github.com/anomalyco/rune/blob/70c5c9668d3e060b3d47ee38207862f4eca1e03a/crates/rune/src/platform.rs), embedding is still Apple/Android only and the [Unix adapter](https://github.com/anomalyco/rune/blob/70c5c9668d3e060b3d47ee38207862f4eca1e03a/vendor/accesskit_unix/src/atspi/bus.rs) still registers with the desktop. A dependency bump does not provide either contract. A coordinated Rune change or a maintained downstream fork would have to supply them. Winit's Wayland window creates its own connection and xdg-shell role, so changing only its display handle would not supply them either.

The experimental GPU host copies through an offscreen texture and a temporary swapchain path. The capture guard proves button routing in a settled layout. It does not prove that the visual and input regions stay synchronized during live transitions or that wheel, tablet, drag, and touch cancellation are routed correctly. The supported host also needs GTK adapters for IME, clipboard, drag and drop, and keep-running and reopen. Do not switch the default while those paths still depend on incomplete fixture adapters.

Keep `wry::WebContext`, tab and popup handling, permission checks, and device-control bindings with Tot's browser engine. Move only the native widget parent and GTK event-loop ownership for the native Wayland path. Leave the X11 child path intact. Replacing WebKitGTK with WPE WebKit would require a separate browser port and profile migration, neither of which this work verifies. [WPE platform API](https://wpewebkit.org/blog/2026-10-06-wpe-platform.html).

Before changing Tot's default, exercise the existing app with one compositor toplevel and one traversable accessibility tree. Verify focus handoff and editing on both sides, site permissions and stored sessions, resize and scale changes, tab switching and recovery, and hide, reopen, and quit. Keep the current Wayland companion until those checks pass.

References are [Wry 0.58 child view support](https://docs.rs/wry/0.58.2/wry/struct.WebViewBuilder.html#method.build_as_child), [the Wayland core protocol](https://wayland.freedesktop.org/docs/html/apa.html), and [Electron's guest view](https://www.electronjs.org/docs/latest/api/webview-tag).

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
