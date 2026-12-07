# Rune in a GTK-owned Wayland window

This is the prototype that preceded the production host in #1649. For current behavior,
supported sessions, and acceptance checks, see [Linux browser embedding](../../../docs/linux-browser-embedding.md).
The [full-app experiment](full-app/README.md) preserves the exact dependency and host patches.
Neither experiment is part of Tot's build.

This fixture runs Rune's real renderer and text editing beside Tot's pinned Wry and WebKitGTK.
It has no Tot host connection and creates a new disposable WebKit profile. It is not a Tot backend.

Build in a disposable export of Tot at `ecbff684a387e27a944ee5c71557ae83151703ea`, the
pre-integration source revision used by the experiment. Set `fixture` to this fixture directory.
Keep the binary, Cargo messages, and profile outside the repository and any installed Tot paths.

```sh
probe=$(mktemp -d)
cargo build --locked --manifest-path apps/rune/Cargo.toml --lib \
	--target-dir "$probe/target" --message-format=json > "$probe/cargo.json"
python3 "$fixture/build.py" "$probe/cargo.json" "$probe/gtk-rune"
```

Run the binary on a private native Wayland display with temporary XDG directories. Serve a local
HTML form with a labeled text input. Log the value and `event.isTrusted` on submission. Pass
the loopback HTTP URL with its path, and set `TOT_RUNE_BROWSER_DATA` to a directory that does
not yet exist.

```sh
GDK_BACKEND=wayland TOT_RUNE_BROWSER_DATA="$probe/browser-profile" \
	"$probe/gtk-rune" "http://127.0.0.1:<port>/fixture.html"
```

1. Count actual toplevels using the compositor, for example with `swaymsg -t get_tree`. Expect one
   `xdg_shell` window with both panes visible.
2. Click the Rune field and type `gpu`, then press Enter using the compositor keyboard. Expect
   `rune-submit=gpu` on standard output.
3. Click the WebKit field and enter `browser`. Expect the page to report `browser` with
   `isTrusted=true`. Click the Rune field again and verify the next submission stays in Rune.
4. Change the scale of the private output from 2× to 1×. Check its window count, the
   `gpu-size` report, and the page's device pixel ratio. Close the window and verify exit.

GTK handles input for both panes. Rune renders into a Vulkan swapchain on a fresh Wayland
subsurface of the GTK toplevel. The fixture uses a GPU copy from Rune's public offscreen
renderer into the swapchain. It does not read the image into CPU memory. The offscreen API
still schedules an unused staging copy and the swapchain must support `COPY_DST`. This probe
does not replace that API, register Rune's accessibility tree, or implement Tot's window lifecycle.

The historical Sway check accepted the fresh child but rejected a surface that already
had a toplevel role with `wl_subcompositor.bad_surface`. With both panes visible at 2×,
WebKit reported a 410 CSS pixel viewport at device pixel ratio 2. Changing to 1× resized
the Rune swapchain from 620×950 to 310×950 device pixels without adding a window.
