// The two depths of colored glass share a sphere and a fixed light source.
// Sample only the visible hemisphere. The surface naturally compresses at the rim.
import type { CompanionMood } from "./companion-mood";

const size = 78;
const looks = {
  idle: { seconds: 18, colors: [0x33208d, 0x4b27dc, 0x8852bf, 0xfc7142, 0xffbd59] },
  working: { seconds: 3.8, colors: [0x10184d, 0x2931ac, 0x3678ed, 0x50e2fc, 0xd0fbff] },
  waiting: { seconds: 26, colors: [0x422041, 0x88403e, 0xe6843f, 0xffbc68, 0xffe5a4] },
  settled: { seconds: 13, colors: [0x103c46, 0x156764, 0x43a88d, 0x86e7bd, 0xd1f3c4] },
};

function surface() {
  const pixels = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - size / 2) / (size / 2 - 1);
      const ny = (size / 2 - y - 0.5) / (size / 2 - 1);
      const radius = Math.hypot(nx, ny);
      if (radius > 1.012) continue;
      const z = Math.sqrt(Math.max(0, 1 - radius * radius));
      const rim = (1 - z) ** 3;
      const reflection = Math.max(0, -0.48 * nx + 0.59 * ny + 0.65 * z);
      pixels.push({
        index: (y * size + x) * 4,
        alpha: Math.min(1, ((1.012 - radius) * size) / 2) * 255,
        x: nx * 0.96 - ny * 0.28,
        y: nx * 0.28 + ny * 0.96,
        z,
        shade: 0.71 + 0.26 * z + 0.13 * reflection,
        gloss: 0.74 * reflection ** 7 + 0.17 * reflection ** 40 + 0.34 * rim,
      });
    }
  }
  return pixels;
}

let hemisphere: ReturnType<typeof surface> | undefined;

export function drawMarble(
  canvas: HTMLCanvasElement,
  mood: CompanionMood,
  moving: boolean,
  phase: { current: number },
) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const pixels = (hemisphere ??= surface());
  if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
  const frame = context.createImageData(size, size);
  const { colors, seconds } = looks[mood];
  const palette = Array.from({ length: 256 }, (_, i) => {
    const position = (i * (colors.length - 1)) / 255;
    const low = Math.floor(position),
      high = Math.min(low + 1, colors.length - 1);
    return [16, 8, 0].map((shift) => {
      const a = (colors[low]! >> shift) & 255,
        b = (colors[high]! >> shift) & 255;
      return a + (b - a) * (position - low);
    });
  });
  function paint() {
    const angle = phase.current;
    const sin = Math.sin(angle),
      cos = Math.cos(angle);
    const flow = 0.76 * Math.sin(angle * 0.63);
    for (const p of pixels) {
      const x = p.x * cos - p.z * sin,
        z = p.x * sin + p.z * cos;
      // A broad molten band folds over itself. A thinner vein sits deeper
      // in the glass and moves at a different apparent speed near the edge.
      const fold = Math.sin(2.8 * x + 1.6 * z + flow);
      const band = -1.48 * p.y + 0.59 * fold + 0.22 * Math.sin(4 * p.y - 2 * z - flow);
      const inner = band + 0.42 * p.z + 0.19 * Math.sin(4.7 * x + 2 * p.y + flow);
      const vein = Math.max(0, 1 - 6.8 * Math.abs(inner)) ** 2;
      const material = Math.max(0, Math.min(1, 0.51 + 0.48 * band + 0.22 * vein));
      const color = palette[Math.round(255 * material)]!;
      const light = Math.min(1, p.gloss + 0.17 * vein * p.z);
      for (let c = 0; c < 3; c++) {
        frame.data[p.index + c] = color[c]! * p.shade * (1 - light) + 255 * light;
      }
      frame.data[p.index + 3] = p.alpha;
    }
    context!.putImageData(frame, 0, 0);
  }
  paint();
  if (!moving) return;
  let handle = 0,
    last = performance.now();
  function tick(time: number) {
    const elapsed = time - last;
    if (elapsed >= 1000 / 30 - 1) {
      phase.current += (Math.min(elapsed, 90) * 2 * Math.PI) / (1000 * seconds);
      last = time;
      paint();
    }
    handle = requestAnimationFrame(tick);
  }
  handle = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(handle);
}
