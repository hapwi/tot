# Rune in a GTK-owned Wayland window

This fixture runs Rune's real renderer and text editing beside Tot's pinned Wry and WebKitGTK.
It has no Tot host connection and creates a new disposable WebKit profile. It is not a Tot backend.

Build against one set of Tot dependency artifacts. Keep the binary, Cargo messages, and profile
outside the repository and any installed Tot paths.

```sh
probe=$(mktemp -d)
cargo build --locked --manifest-path apps/rune/Cargo.toml --lib --message-format=json > "$probe/cargo.json"
python3 test/fixtures/rune-wayland/build.py "$probe/cargo.json" "$probe/gtk-rune"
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
