"""Run with uv run --with fonttools prepare.py GeistMonoHighlight.ttf."""
import gzip
import hashlib
import sys
from io import BytesIO
from pathlib import Path

from fontTools.ttLib import TTFont

source = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(source).hexdigest() != "4c2c3160f36b814310eb8cbcedc7101cdba93599b560cbc9a7633f2a8e512c7f":
    raise ValueError("Unexpected Geist Mono Highlight revision")

def save(name, data):
    Path(__file__).with_name(name + ".ttf.gz").write_bytes(gzip.compress(data, mtime=0))

save("GeistMonoHighlight", source)
# Rune uses the first CPAL palette. Give the dark palette a distinct family.
font = TTFont(BytesIO(source), recalcTimestamp=False)
palette = font["CPAL"]
palette.palettes.reverse()
palette.paletteTypes.reverse()
for record in font["name"].names:
    if record.nameID in (1, 3, 4, 6):
        name = record.toUnicode().replace("Highlight", "HighlightDark")
        record.string = name.encode(record.getEncoding())
out = BytesIO()
font.save(out)
save("GeistMonoHighlightDark", out.getvalue())
print(font["name"].getDebugName(0))
