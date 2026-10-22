#!/bin/sh
set -eu
# Pebble is the Tot logo whichever companion is chosen. Bump `version` whenever the art changes so
# installed PWAs and apple-touch icons fetch new files instead of a cached copy.
version=v3
source_art=public/assets/tot-pebble-face.png
icons=public/assets/pwa
mkdir -p "$icons"
for size in 32 180 192 512; do
  subject=$((size * 84 / 100))
  magick -size "${size}x${size}" xc:'#eef3fc' \( "$source_art" -trim +repage -resize "${subject}x${subject}" \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-${version}-${size}.png"
done
magick -size 512x512 xc:'#eef3fc' \( "$source_art" -trim +repage -resize 348x348 \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-${version}-maskable-512.png"
cp "$icons/tot-${version}-512.png" desktop/icon.png
# T3's project icon resolver also looks for this conventional file in the workspace.
cp "$icons/tot-${version}-32.png" public/favicon.png
