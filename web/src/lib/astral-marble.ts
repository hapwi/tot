// The two depths of colored glass share a sphere and a fixed light source.
// Sample only the visible hemisphere. The surface naturally compresses at the rim.
import type { CompanionMood } from "./companion-mood";

const looks = {
  idle: { seconds: 18, colors: [0x373441, 0x867d9a, 0xd6d0e0] },
  working: { seconds: 3.8, colors: [0x303a48, 0x758da4, 0xd0dce2] },
  waiting: { seconds: 26, colors: [0x463b36, 0xa58b72, 0xe1d2be] },
  settled: { seconds: 13, colors: [0x313f3c, 0x7c988c, 0xcfddd4] },
};

function surface(size: number) {
  const pixelRadius = size / 2;
  const pixels = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - size / 2) / pixelRadius;
      const ny = (size / 2 - y - 0.5) / pixelRadius;
      const radius = Math.hypot(nx, ny);
      const coverage = Math.min(1, (1 - radius) * pixelRadius + 0.5);
      if (coverage <= 0) continue;
      const z = Math.sqrt(Math.max(0, 1 - radius * radius));
      const rim = (1 - z) ** 3;
      const reflection = Math.max(0, -0.48 * nx + 0.59 * ny + 0.65 * z);
      pixels.push({
        index: (y * size + x) * 4,
        alpha: coverage * 255,
        x: nx * 0.96 - ny * 0.28,
        y: nx * 0.28 + ny * 0.96,
        z,
        shade: 0.71 + 0.26 * z + 0.13 * reflection,
        gloss: 0.63 * reflection ** 7 + 0.3 * reflection ** 68 + 0.34 * rim,
      });
    }
  }
  return pixels;
}

export function drawMarble(
  canvas: HTMLCanvasElement,
  mood: CompanionMood,
  moving: boolean,
  phase: { current: number },
) {
  const context = canvas.getContext("2d");
  if (!context) return;
  let pixels: ReturnType<typeof surface>;
  let frame: ImageData;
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
      // Two diffuse layers at different depths drift past each other under the glass.
      const fold = Math.sin(2.8 * x + 1.6 * z + flow);
      const band = -1.48 * p.y + 0.59 * fold + 0.22 * Math.sin(4 * p.y - 2 * z - flow);
      const inner = band + 0.42 * p.z + 0.19 * Math.sin(4.7 * x + 2 * p.y + flow);
      const mist = 1 / (1 + 7 * inner * inner);
      const material = Math.max(0, Math.min(1, 0.43 + 0.28 * band + 0.32 * mist));
      const color = palette[Math.round(255 * material)]!;
      const light = Math.min(1, p.gloss + 0.08 * mist * p.z);
      for (let c = 0; c < 3; c++) {
        frame.data[p.index + c] = color[c]! * p.shade * (1 - light) + 255 * light;
      }
      frame.data[p.index + 3] = p.alpha;
    }
    context!.putImageData(frame, 0, 0);
  }
  function resize() {
    const size = Math.max(
      1,
      Math.round(canvas.getBoundingClientRect().width * window.devicePixelRatio),
    );
    if (frame?.width === size) return;
    canvas.width = canvas.height = size;
    frame = context!.createImageData(size, size);
    pixels = surface(size);
    paint();
  }
  // CSS size and device density can change independently when zooming or moving displays.
  let density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  function densityChanged() {
    density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    density.addEventListener("change", densityChanged, { once: true });
    resize();
  }
  density.addEventListener("change", densityChanged, { once: true });
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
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
  if (moving) handle = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(handle);
    observer.disconnect();
    density.removeEventListener("change", densityChanged);
  };
}
