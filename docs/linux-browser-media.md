# Linux AppImage browser media

This guide applies only to builds with the `linux-webkit` compatibility feature. The default Linux app uses Chromium.

Tot's embedded Linux browser uses system WebKitGTK 4.1 and GStreamer. The optional x64
AppImage media payload fills missing MP4 demux, AAC parsing, H.264/AAC software decode, and
PulseAudio-compatible output. It never installs packages, starts another browser, or downloads
codecs at launch. It does not change browser window placement. Test the embedded Work browser
on X11 or XWayland. Native Wayland embedding is a separate browser limitation.

## Build a local candidate

Build the payload on Ubuntu 24.04 x64, the Linux release builder baseline. Enable the official
APT source indexes for the same suites as the binary indexes, including Universe for
`gst-libav1.0`. Install build tools in the build environment, not on the test machine:

```sh
sudo apt-get install build-essential ca-certificates curl dpkg-dev libgstreamer1.0-dev \
  libgstreamer-plugins-base1.0-dev meson nasm patchelf xz-utils
sh scripts/linux-browser-media.sh "$PWD/out/linux-browser-media"
TOT_LINUX_BROWSER_MEDIA_DIR="$PWD/out/linux-browser-media" node scripts/release-build.ts
```

The second command uses the existing native desktop staging output. The payload goes into the
AppImage only, not the host runtime or Mac package. The release workflow does not opt in.
Use a local image, fresh HOME/XDG directories and a disposable desktop and audio session.
Run `Tot.AppImage --check-browser-media` and play a local MP4 with H.264 video and AAC audio
inside Tot. Confirm decoded video and a non-silent stream on the private audio output.
The element check alone does not prove playback.

The builder selects four plugins from Ubuntu's authenticated Good package and retains their
matching distro sources and notices. It rebuilds GStreamer Libav against digest-pinned,
decode-only LGPL FFmpeg. Its private shared libraries use distinct names and relative lookup.
The AppImage does not replace the system GStreamer, scanner, WebKitGTK, GTK, GLib or sound
server. AppRun discovers missing plugin groups through the system GStreamer, leaves
explicit plugin paths first, and puts the fallback registry in Tot's cache. It does not set
`LD_LIBRARY_PATH`, disable the WebKit sandbox or change system plugin paths.

The intended minimum is the Ubuntu 24.04 x64 library baseline and a system GStreamer 1.24
or later with its base plugins and the system audio stack. Package presence is not playback
certification for every distro, compositor, device, streaming mode or profile. This bundle
does not claim older GStreamer, Linux arm64, DRM, HEVC, or every site streaming format.

## Distribution

Keep `browser-media/NOTICE.txt`, the licenses and the exact source archives and recipe in
`browser-media/source/` with the payload. Use the recorded Ubuntu archive revision for
rebuilding Good and `TOT_MEDIA_SOURCES` to re-use archived source inputs. Review distro
security updates and pinned FFmpeg updates when preparing a release.

FFmpeg's LGPL terms and GStreamer's plug-in licenses do not establish AVC or AAC patent
rights. Before publishing an AppImage with the payload, confirm whether the intended
audience and territories are covered for distribution of the included decoders. There is
no recorded clearance for Tot. Distro-native packages could depend on codecs supplied by
the distro instead, but that would not fix the existing AppImage install and update path. The [FFmpeg licensing guidance](https://ffmpeg.org/legal.html)
and [GStreamer licensing FAQ](https://gstreamer.freedesktop.org/documentation/frequently-asked-questions/licensing.html)
describe that distinction. Keep the payload out of normal distribution pending that decision.
