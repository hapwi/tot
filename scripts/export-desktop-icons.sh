#!/bin/sh
set -eu
source_art=public/assets/tot-marble.png
write_icon() {
  size=$1
  subject=$((size * 84 / 100))
  magick -size "${size}x${size}" xc:'#eef3fc' \
    \( "$source_art" -trim +repage -resize "${subject}x${subject}" \) \
    -gravity center -compose over -composite -alpha off "PNG24:$2"
}
write_icon 512 apps/rune/assets/icon.png
# Linux docks use the PNG's own alpha channel for the icon outline.
magick apps/rune/assets/icon.png \( -size 512x512 xc:black -fill white -draw 'roundrectangle 0,0 511,511 112,112' \) \
  -alpha off -compose CopyOpacity -composite PNG32:apps/rune/assets/tot-linux-icon.png
# T3's project icon resolver also looks for this conventional file in the workspace.
write_icon 32 public/favicon.png
