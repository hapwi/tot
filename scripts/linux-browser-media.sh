#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || [ -e "$1" ]; then
  printf '%s\n' 'Usage: linux-browser-media.sh NEW_OUTPUT_DIRECTORY' >&2
  exit 2
fi
. /etc/os-release
if [ "${ID:-}:${VERSION_ID:-}:$(uname -m)" != ubuntu:24.04:x86_64 ]; then
  printf '%s\n' 'Build the Linux media payload on Ubuntu 24.04 x86_64.' >&2
  exit 2
fi

recipe=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
output=$(realpath -m -- "$1")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
sources="$work/payload/source"
mkdir -p "$sources" "$work/payload/mp4" "$work/payload/output" "$work/payload/decoders"
ffmpeg=ffmpeg-6.1.6
source_cache=
if [ -n "${TOT_MEDIA_SOURCES:-}" ]; then
  source_cache=$(realpath -- "$TOT_MEDIA_SOURCES")
fi
cd "$sources"
if [ -n "$source_cache" ]; then
  cp -- "$source_cache"/*.dsc "$source_cache"/*.tar.xz "$source_cache"/*.tar.xz.asc .
else
  apt-get source --download-only gst-plugins-good1.0 gst-libav1.0
  curl -fsSL --retry 3 "https://ffmpeg.org/releases/$ffmpeg.tar.xz" -o "$ffmpeg.tar.xz"
fi
printf '%s  %s\n' d4fcb164028dd3beee5d92c0ac72e46aac6973c75ea12dc14de07bf8f407370a "$ffmpeg.tar.xz" | sha256sum -c -
cp "$recipe/linux-browser-media.sh" "$recipe/linux-browser-media-probe.c" .
good=$(sed -n 's/^Version: //p' gst-plugins-good1.0_*.dsc)
libav=$(sed -n 's/^Version: //p' gst-libav1.0_*.dsc)

cd "$work"
apt-get download "gstreamer1.0-plugins-good=$good"
dpkg-deb -x gstreamer1.0-plugins-good_*.deb good
good_lib=good/usr/lib/x86_64-linux-gnu/gstreamer-1.0
cp "$good_lib/libgstisomp4.so" "$good_lib/libgstaudioparsers.so" payload/mp4/
cp "$good_lib/libgstautodetect.so" "$good_lib/libgstpulseaudio.so" payload/output/
cp good/usr/share/doc/gstreamer1.0-plugins-good/copyright payload/GStreamer-good-copyright.txt

tar -xf "$sources/$ffmpeg.tar.xz"
cd "$ffmpeg"
./configure --prefix="$work/ffmpeg" --build-suffix=-tot-media \
  --disable-autodetect --disable-everything --disable-programs --disable-doc --disable-network \
  --disable-static --enable-shared --disable-avdevice --disable-postproc \
  --enable-decoder=h264,aac --enable-parser=h264,aac
make -j "$(nproc)"
make install
cp COPYING.LGPLv2.1 "$work/payload/FFmpeg-LGPL-2.1.txt"
cp -P "$work/ffmpeg/lib/"lib*-tot-media.so.[0-9]* "$work/payload/decoders/"
for library in "$work/payload/decoders/"*.so.*; do
  [ -L "$library" ] || patchelf --set-rpath '$ORIGIN' "$library"
done

cd "$work"
# Ubuntu's libav patch tracks system libav paths, not our relocatable libraries.
dpkg-source --skip-patches -x "$sources"/gst-libav1.0_*.dsc gst-libav
for pc in "$work/ffmpeg/lib/pkgconfig/"*-tot-media.pc; do
  ln -s "$(basename "$pc")" "${pc%-tot-media.pc}.pc"
done
PKG_CONFIG_PATH="$work/ffmpeg/lib/pkgconfig" meson setup gst-libav-build gst-libav \
  --wrap-mode=nofallback --buildtype=release -Ddoc=disabled -Dtests=disabled
ninja -C gst-libav-build ext/libav/libgstlibav.so
cp gst-libav-build/ext/libav/libgstlibav.so payload/decoders/
patchelf --set-rpath '$ORIGIN' payload/decoders/libgstlibav.so
cp gst-libav/COPYING payload/GStreamer-libav-LGPL-2.1.txt
cc -O2 "$recipe/linux-browser-media-probe.c" -o payload/probe $(pkg-config --cflags --libs gstreamer-1.0)
cat > payload/NOTICE.txt <<NOTICE
This AppImage uses code from GStreamer Good ($good), GStreamer Libav ($libav),
and FFmpeg ($ffmpeg), including LGPL-2.1-or-later code. See the included notices,
license texts and source/ directory for the corresponding source and build recipe.
GStreamer Good binaries are from Ubuntu. This bundle builds GStreamer Libav
against a reduced, dynamically linked FFmpeg with no GPL or nonfree options.
NOTICE

# Prove these factories are provided by this payload even if the builder has its own codecs.
GST_PLUGIN_SYSTEM_PATH_1_0= GST_PLUGIN_PATH_1_0="$work/payload/mp4:$work/payload/decoders:$work/payload/output" \
  GST_REGISTRY="$work/check.bin" payload/probe
mv payload "$output"
