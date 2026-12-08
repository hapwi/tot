# Tot Chromium development preview

This opt-in Apple Silicon preview paints CEF into Rune's existing Work browser.
Tot controls an isolated Chromium process and its own tabs. The desktop backend
routes snapshot, click and scroll through the pinned public Tot Browse fork over
the helper's inherited pipe. There's no extension, personal browser discovery,
or DevTools listener.

## Build and launch

Use the Apple Silicon minimal CEF SDK with CEF 156.0.34 and Chromium
156.0.8078.129, from the [official CEF downloads](https://cef-builds.spotifycdn.com/index.html).
The broker and its render, GPU and utility helpers build as a separate app bundle
with the CEF sandbox enabled.

```sh
cmake -S apps/cef -B out/tot-cef -DCEF_ROOT=/absolute/path/to/cef-sdk -DPROJECT_ARCH=arm64 -DCMAKE_BUILD_TYPE=Release
cmake --build out/tot-cef --parallel
TOT_RUNE_CEF_APP="$PWD/out/tot-cef/Tot Chromium.app" npm run desktop:dev
```

For a Linux dev host, append the printed `-- --connect PORT INSTANCE_ID` to
the last command on the Mac. Linux doesn't need the SDK or a local browser.
Close any open Tot Dev window before launching a different build. The Mac app won't fall back to WebKit if the requested helper is unavailable.
Open a Work tab to see **Chromium · Tot Browse**, then use its browser test prompt
to open and click in an agent-owned tab.

The preview does not replace installed Tot. It does not include production signing
and update packaging, popup-based sign-in, native accessibility or IME integration.
