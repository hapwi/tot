#!/bin/sh
set -eu
# Version the exported icons so installed PWAs can fetch updated artwork.
version=v4
source_art=public/assets/tot-marble.png
icons=public/assets/pwa
mkdir -p "$icons"
for size in 32 180 192 512; do
  subject=$((size * 84 / 100))
  magick -size "${size}x${size}" xc:'#eef3fc' \( "$source_art" -trim +repage -resize "${subject}x${subject}" \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-${version}-${size}.png"
done
magick -size 512x512 xc:'#eef3fc' \( "$source_art" -trim +repage -resize 348x348 \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-${version}-maskable-512.png"
cp "$icons/tot-${version}-512.png" apps/rune/assets/icon.png
# Linux docks use the PNG's own alpha channel for the icon outline.
magick apps/rune/assets/icon.png \( -size 512x512 xc:black -fill white -draw 'roundrectangle 0,0 511,511 112,112' \) \
  -alpha off -compose CopyOpacity -composite PNG32:apps/rune/assets/tot-linux-icon.png
# T3's project icon resolver also looks for this conventional file in the workspace.
cp "$icons/tot-${version}-32.png" public/favicon.png
