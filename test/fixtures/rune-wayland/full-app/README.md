# Full Tot GTK host experiment

This is the source used for the pre-production GPU and accessibility checks. Nothing here is
linked into Tot's build. The experimental GTK host is unsuitable for a real browser profile or
an ordinary desktop session. Use [Linux browser embedding](../../../../docs/linux-browser-embedding.md)
to test the production host introduced by #1649.

The historical run found three failures that shaped the production host. A synchronous browser
command during Rune's draw reentered the focus handler and aborted. Hiding a focused WebKit
widget left a stale visible entry in AT-SPI. Early input masks could send a trusted click to
the page under a Rune menu. The fixture demonstrates deferred commands, slot detachment without
discarding the WebView, and matching visual and input cutouts under a settled layout.

## Build in disposable source directories

Export Tot at `ecbff684a387e27a944ee5c71557ae83151703ea` and Rune at
`e598e8f9b29460df2595942e1da8cd5388531740` to sibling directories named `tot-src` and `rune-src`.
Run `git apply --check --unidiff-zero` and then `git apply --unidiff-zero` in each copy with its
[Tot patch](tot.patch) or [Rune patch](rune.patch). The patches omit context and are only for the
exact revisions above. The local dependency paths in the Tot patch assume this directory layout.

With `fixture` set to the absolute path of the parent fixture directory and `scratch` set to
the directory containing both source copies, build the two native objects and the app.

```sh
cc -c "$fixture/native_pane.c" -o "$scratch/pane.o" $(pkg-config --cflags gtk+-3.0 wayland-client)
cc -c "$fixture/full-app/gtk_socket.c" -o "$scratch/socket.o" $(pkg-config --cflags gtk+-3.0 atk)
cargo +stable rustc --offline --locked --manifest-path "$scratch/tot-src/apps/rune/Cargo.toml" \
	--target-dir "$scratch/target" --bin tot-rune -- \
	-l wayland-client -C "link-arg=$scratch/pane.o" -C "link-arg=$scratch/socket.o"
```

## Verify the boundary

Use a private native Wayland display and a private D-Bus session. Start its accessibility registry
and enable its AT-SPI status. Use disposable XDG directories and set `GSETTINGS_BACKEND=memory`
before starting the bus. Use a new XDG cache directory for each bus. On systems whose AT-SPI launcher selects dbus-broker and expects a user
systemd, use `ATSPI_DBUS_IMPLEMENTATION=dbus-daemon` for the private fixture session.

Set `TOT_RUNE_GTK_LIFECYCLE_FIXTURE=1`, `TOT_RUNE_WINDOW_BACKEND=wayland`, and
`GDK_BACKEND=wayland`. Set `RUNE_GTK_ATSPI_EMBEDDED_FIXTURE` to a new, private file path and
`TOT_RUNE_BROWSER_DATA` to a disposable profile path. Use `--connection-stdin` with a
loopback-only connection fixture. This is the non-hosting launch path. Use a page with a labeled
input and record its native `pointerdown`, keyboard, and form events.

- Count one compositor toplevel with Work open. Navigate via Tot's browser controls.
- Click **More browser controls**, then **Find in page** over the page. Verify Rune opens Find
  and the page records no pointer event. Click an exposed field and verify a trusted submission.
  Repeat the covered click at another scale.
- Use `atspi_action.py "Work area" activate` in the same private AT-SPI session. Verify the
  action changes Tot. With the page visible, compare the ancestors of the Rune action and
  the WebKit form entry. They must have the same application ancestor.
- Focus the web field, type a value and submit it. Close Work and check `atspi_action.py`
  cannot find the now-hidden entry. Reopen Work and submit the retained value without typing
  it again. The page should report two trusted submissions and only one navigation.
- From a different process on the same private accessibility bus, call
  `org.a11y.atspi.Socket.Embedded` at the name and object path in the plug ID file with any
  valid object path argument. It must fail with `org.freedesktop.DBus.Error.AccessDenied`.
- Close the fixture window. Verify that its compositor window and AT-SPI application leave.

The private file is only a prototype handoff between the two adapters. The plug binds once to a
same-process D-Bus caller. A supported adapter must bind it to the exact GTK window owner and
handle replacement, disconnect, and stale actions.
The GPU path uses an offscreen texture and a swapchain copy. The input guard is for button
sequences in a settled layout. It does not prove atomic frame publication, all input classes,
or production app lifecycle and security parity.
