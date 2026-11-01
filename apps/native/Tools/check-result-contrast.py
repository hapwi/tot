"""Check rendered quote/link contrast using native screenshots and their accessibility frames."""
import collections
import json
import math
import sys
import struct
import subprocess

with open(sys.argv[1], 'rb') as screenshot:
    header = screenshot.read(24)
assert header[:8] == b'\x89PNG\r\n\x1a\n', 'Use the original native PNG screenshot'
image_width, image_height = struct.unpack('!II', header[16:24])
pixels = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', sys.argv[1], '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
assert len(pixels) == image_width * image_height * 3
metrics = json.load(open(sys.argv[2]))
scale = image_width / metrics['appWidth']

def luminance(rgb):
    channels = [v / 255 for v in rgb]
    linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in channels]
    return sum(a * b for a, b in zip(linear, [0.2126, 0.7152, 0.0722]))

results = []
for name in ['quote', 'link']:
    x, y, width, height = metrics[name]
    left, top = max(0, math.floor(x * scale)), max(0, math.floor(y * scale))
    right, bottom = min(image_width, math.ceil((x + width) * scale)), min(image_height, math.ceil((y + height) * scale))
    colors = collections.Counter(tuple(pixels[(row * image_width + col) * 3:(row * image_width + col) * 3 + 3]) for row in range(top, bottom) for col in range(left, right))
    background = colors.most_common(1)[0][0]
    solid = [rgb for rgb, count in colors.items() if count >= 10]
    foreground = (max if metrics['appearance'] == 'dark' else min)(solid, key=luminance)
    levels = sorted([luminance(background), luminance(foreground)])
    contrast = (levels[1] + 0.05) / (levels[0] + 0.05)
    results.append(dict(element=name, background=background, foreground=foreground, contrast=round(contrast, 2)))
    assert contrast >= 4.5, f'{metrics["appearance"]} {name} contrast {contrast:.2f} is below 4.5:1'
print(json.dumps(dict(appearance=metrics['appearance'], renderedPixels=results)))
