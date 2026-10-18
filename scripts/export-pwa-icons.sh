#!/bin/sh
set -eu
source_art=public/assets/tot-knot-face.png
icons=public/assets/pwa
mkdir -p "$icons"
for size in 32 180 192 512; do
  subject=$((size * 84 / 100))
  magick -size "${size}x${size}" xc:'#eef3fc' \( "$source_art" -trim +repage -resize "${subject}x${subject}" \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-v2-${size}.png"
done
magick -size 512x512 xc:'#eef3fc' \( "$source_art" -trim +repage -resize 348x348 \) -gravity center -compose over -composite -alpha off "PNG24:$icons/tot-v2-maskable-512.png"
