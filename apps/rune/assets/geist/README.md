# Geist Mono Highlight

[Geist Mono Highlight](https://geist-mono-highlight.vercel.app/) combines Geist Mono
with Shu Ding’s gpu-lexer model. The original font metadata credits Copyright 2024
The Geist Project Authors (https://github.com/vercel/geist-font.git).

The light asset contains the unmodified TTF. Tot’s dark variant reverses the
two CPAL palettes and renames the family because Rune selects palette zero.
Both use the default THME value of 1. The font remains under the SIL Open Font
License 1.1 and the embedded model under MIT. The original notices ship with
desktop and iOS from [the shared fonts directory](../../../native/Shared/Resources/Fonts/).

To regenerate, download [the original TTF](https://geist-mono-highlight.vercel.app/GeistMonoHighlight.ttf)
and run `uv run --with fonttools prepare.py /path/to/GeistMonoHighlight.ttf`
from this directory. The script verifies the source checksum before writing.
