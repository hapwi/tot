// A small glass marble rendered per pixel: rays pass through a refracting sphere and
// gather light from two layers of luminous gas that turns, folds and rises, so near and far
// layers drift apart. The glass highlight travels around the sphere against the gas, and a
// new state's color rolls in as a front.
import type { CompanionMood } from "./companion-mood";

type Rgb = readonly [number, number, number];
type MarbleLook = { glass: Rgb; mist: Rgb; accent: Rgb };
export type MarbleRaster = (frame: {
  rotation: readonly [number, number, number, number];
  field: readonly [number, number, number, number];
  highlight: readonly [number, number, number, number];
  tangent: Rgb;
  bitangent: Rgb;
  glow: number;
  base: MarbleLook;
  sweeps: readonly { look: MarbleLook; edge: number }[];
}) => void;
const rgb = (hex: number): Rgb => [
  ((hex >> 16) & 255) / 255,
  ((hex >> 8) & 255) / 255,
  (hex & 255) / 255,
];

// Rates are per second. `spin` turns the gas, `swirl` folds it and `rise` lifts it upward.
// Each state keeps one hue: deep glass, a mist and a lighter, slightly shifted accent.
const looks = {
  idle: {
    spin: 0.22,
    swirl: 0.26,
    rise: 0.03,
    glow: 1,
    glass: rgb(0x1e1433),
    mist: rgb(0x7a55c8),
    accent: rgb(0xf0b4ff),
  },
  working: {
    spin: 1.9,
    swirl: 0.8,
    rise: 0,
    glow: 1.1,
    glass: rgb(0x0a1b33),
    mist: rgb(0x2b70d6),
    accent: rgb(0x8cf2ff),
  },
  waiting: {
    spin: 0.05,
    swirl: 0.5,
    rise: 0.55,
    glow: 1.05,
    glass: rgb(0x2b1608),
    mist: rgb(0xc86a1c),
    accent: rgb(0xffe08a),
  },
  settled: {
    spin: 0.5,
    swirl: 0.5,
    rise: 0.08,
    glow: 1.2,
    glass: rgb(0x0a2820),
    mist: rgb(0x1f9470),
    accent: rgb(0xc4ff9c),
  },
};

type Front = { mood: CompanionMood; progress: number };
export type MarbleMotion = {
  spin: number;
  swirl: number;
  rise: number;
  shell: number;
  clock: number;
  mood: CompanionMood;
  fronts: Front[];
};

const TRANSITION_SECONDS = 1.1;
const STEPS = 7;

// Blend between pseudo-random values so motion can wander without jumping at a boundary.
function drift(time: number) {
  const step = Math.floor(time);
  const fraction = time - step;
  const ease = fraction * fraction * (3 - 2 * fraction);
  const sample = (index: number) => {
    const hash = Math.sin(index * 127.1 + 311.7) * 43758.5453;
    return 2 * (hash - Math.floor(hash)) - 1;
  };
  return (1 - ease) * sample(step) + ease * sample(step + 1);
}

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
      const r = Math.min(radius, 1);
      const z = Math.sqrt(Math.max(0, 1 - r * r));
      // Refraction bends rays toward the center, magnifying the gas behind the front surface.
      const bend = 0.8 - 0.12 * r * r;
      const samples = new Float32Array(STEPS * 3);
      for (let s = 0; s < STEPS; s++) {
        samples[s * 3] = nx * bend;
        samples[s * 3 + 1] = ny * bend;
        samples[s * 3 + 2] = z * (0.92 - (1.84 * (s + 0.5)) / STEPS);
      }
      // Soft fixed shading from above left gives volume; its caustic gathers lower right.
      const reflection = Math.max(0, -0.42 * nx + 0.56 * ny + 0.71 * z);
      const caustic = Math.max(0, 0.6 * nx - 0.8 * ny) ** 2 * Math.exp(-(((r - 0.76) / 0.14) ** 2));
      pixels.push({
        index: (y * size + x) * 4,
        alpha: coverage * 255,
        samples,
        nx,
        ny,
        z,
        step: (1.84 * z) / STEPS,
        fresnel: (1 - z) ** 2.5,
        caustic,
        sheen: 0.12 * reflection ** 10,
        edge: Math.max(0, (r - 0.9) / 0.1) ** 2,
      });
    }
  }
  return pixels;
}

export function drawMarble(
  canvas: HTMLCanvasElement,
  mood: CompanionMood,
  moving: boolean,
  motion: { current: MarbleMotion | null },
  rasterLimit = Infinity,
  raster?: MarbleRaster,
) {
  const context = raster ? null : canvas.getContext("2d");
  if (!raster && !context) return;
  let pixels: ReturnType<typeof surface>;
  let frame: ImageData;
  const seed = Math.random() * 512;
  motion.current ??= {
    spin: seed,
    swirl: seed * 1.7,
    rise: 0,
    shell: seed * 0.3,
    clock: seed,
    mood,
    fronts: [],
  };
  const state = motion.current;
  // A new state rolls in over whatever is showing, including a front still in progress.
  const target = state.fronts.at(-1)?.mood ?? state.mood;
  if (!moving) {
    state.mood = mood;
    state.fronts = [];
  } else if (target !== mood) {
    state.fronts.push({ mood, progress: 0 });
    if (state.fronts.length > 3) state.mood = state.fronts.shift()!.mood;
  }
  const look = looks[mood];

  function paint() {
    const { spin, swirl, rise, shell, clock, fronts } = state;
    // Tilt the spin axis slowly so the gas never repeats the same pass.
    const tilt = 0.42 + 0.3 * drift(clock * 0.09 + 17);
    const sinSpin = Math.sin(spin),
      cosSpin = Math.cos(spin),
      sinTilt = Math.sin(tilt),
      cosTilt = Math.cos(tilt);
    // The highlight orbits an axis leaning toward the viewer, so it crosses the front, rounds
    // a side foreshortened and returns from the other side.
    const hx0 = -0.68 * Math.sin(shell),
      hz0 = 0.68 * Math.cos(shell);
    const hx = hx0,
      hy = 0.76 * 0.85 - hz0 * 0.53,
      hz = 0.76 * 0.53 + hz0 * 0.85;
    // The reflection is a broad soft window, stretched along its path so it curves with the glass.
    const tx = -Math.cos(shell),
      ty = 0.53 * Math.sin(shell),
      tz = -0.85 * Math.sin(shell);
    const bx = hy * tz - hz * ty,
      by = hz * tx - hx * tz,
      bz = hx * ty - hy * tx;
    const strength = 0.24 + 0.3 * Math.max(0, hz);
    const a = swirl,
      b = swirl * 1.31 + 2.1 + 0.6 * drift(clock * 0.13 + 41),
      c = swirl * 0.77 + 4.3;
    const breath = 1 + 0.1 * Math.sin(clock * 1.3) * (mood === "waiting" ? 1 : 0.4);
    const glow = look.glow * breath;
    const base = looks[state.mood];
    const sweeps = fronts.map((front) => {
      const eased = front.progress * front.progress * (3 - 2 * front.progress);
      return { look: looks[front.mood], edge: -1.6 + 3.3 * eased };
    });
    if (raster) {
      raster({
        rotation: [sinSpin, cosSpin, sinTilt, cosTilt],
        field: [a, b, c, rise],
        highlight: [hx, hy, hz, strength],
        tangent: [tx, ty, tz],
        bitangent: [bx, by, bz],
        glow,
        base,
        sweeps,
      });
      return;
    }
    const data = frame.data;

    for (const p of pixels) {
      let veils = 0,
        threads = 0,
        hot = 0,
        transmit = 1;
      const s = p.samples;
      for (let k = 0; k < STEPS; k++) {
        const px = s[k * 3]!,
          py = s[k * 3 + 1]!,
          pz = s[k * 3 + 2]!;
        // Turn about a tilted axis, then lift the field so waiting gas visibly rises.
        const x0 = px * cosSpin + pz * sinSpin;
        const z0 = -px * sinSpin + pz * cosSpin;
        const y = py * cosTilt - z0 * sinTilt - rise;
        const z = py * sinTilt + z0 * cosTilt;
        // Domain warping folds straight sheets into curling, overlapping veils.
        let qx = 1.3 * x0,
          qy = 1.3 * y,
          qz = 1.3 * z;
        qx += 0.62 * Math.sin(1.4 * qy + a);
        qy += 0.62 * Math.sin(1.4 * qz + b);
        qz += 0.62 * Math.sin(1.4 * qx + c);
        qx += 0.32 * Math.sin(2.3 * qz - b);
        qy += 0.32 * Math.sin(2.3 * qx + c);
        const sheet = Math.sin(qx + 0.8 * qy - 0.45 * qz);
        const thread = Math.sin(1.7 * qy - 1.15 * qz + 0.55 * qx + 1.3);
        // Clear gaps between the veils keep each layer readable through the ones in front.
        const haze = Math.max(0, 1 / (1 + 3 * sheet * sheet) - 0.32);
        const veil = 2.2 * haze * haze;
        const filament = Math.max(0, 1 / (1 + 10 * thread * thread) - 0.2);
        // The gas gathers around a light inside the marble and thins toward clear glass.
        const radius = px * px + py * py + pz * pz;
        const core = glow / (1 + 4 * radius);
        const gather = Math.max(0, 1 - 1.1 * radius) * p.step * transmit;
        const lit = filament * (0.15 + 0.85 * veil);
        veils += gather * veil * (0.12 + 1.3 * core);
        threads += gather * lit * (0.15 + 1.6 * core);
        hot += gather * lit * core * core;
        transmit *= 1 - Math.min(0.9, (gather / transmit) * (1.1 * veil + 0.6 * filament));
      }
      // Each incoming state advances as a soft, current-shaped front across the sphere.
      let glass = base.glass,
        mist = base.mist,
        accent = base.accent;
      if (sweeps.length) {
        const along = 0.86 * p.nx + 0.3 * p.ny - 0.4 * p.z + 0.14 * Math.sin(3 * p.ny + a);
        for (const sweep of sweeps) {
          const mix = Math.max(0, Math.min(1, (sweep.edge - along) / 0.45 + 0.5));
          if (mix === 0) continue;
          const blend = (from: Rgb, to: Rgb): Rgb => [
            from[0] + (to[0] - from[0]) * mix,
            from[1] + (to[1] - from[1]) * mix,
            from[2] + (to[2] - from[2]) * mix,
          ];
          glass = blend(glass, sweep.look.glass);
          mist = blend(mist, sweep.look.mist);
          accent = blend(accent, sweep.look.accent);
        }
      }
      const facing = p.nx * hx + p.ny * hy + p.z * hz;
      const along = (p.nx * tx + p.ny * ty + p.z * tz) / 0.55;
      const across = (p.nx * bx + p.ny * by + p.z * bz) / 0.26;
      const highlight =
        facing > 0
          ? strength * Math.min(1, 3 * facing) * Math.exp(-along * along - across * across)
          : 0;
      const body = 0.5 + 0.5 * p.z;
      const reflect = 0.4 * p.fresnel;
      const edge = 1 - 0.35 * p.edge;
      const light = Math.min(1, p.sheen + highlight);
      for (let ch = 0; ch < 3; ch++) {
        const tinted =
          glass[ch]! * body * (0.35 + 0.65 * transmit) +
          2.2 * veils * mist[ch]! +
          2.4 * threads * accent[ch]! +
          0.8 * hot * (0.5 + 0.5 * accent[ch]!) +
          reflect * (0.45 * accent[ch]! + 0.25) +
          0.45 * p.caustic * accent[ch]!;
        // Soft shoulder keeps bright gas from clipping into flat white.
        const mapped = (1 - Math.exp(-1.6 * tinted * edge)) / (1 - Math.exp(-1.6));
        data[p.index + ch] = 255 * (mapped * (1 - light) + light);
      }
      data[p.index + 3] = p.alpha;
    }
    context!.putImageData(frame, 0, 0);
  }
  let lastSize = 0;
  function resize() {
    const size = Math.max(
      1,
      Math.min(
        rasterLimit,
        Math.round(canvas.getBoundingClientRect().width * window.devicePixelRatio),
      ),
    );
    if (lastSize === size) return;
    lastSize = size;
    canvas.width = canvas.height = size;
    if (context) {
      frame = context.createImageData(size, size);
      pixels = surface(size);
    }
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
      const seconds = Math.min(elapsed, 90) / 1000;
      // Each rate wanders on its own slow curve, so speed changes feel organic.
      const turn = seconds * look.spin * (1 + 0.3 * drift(state.clock * 0.21 + 5));
      state.spin += turn;
      state.shell -= 0.45 * turn + seconds * 0.15;
      state.swirl += seconds * look.swirl * (1 + 0.4 * drift(state.clock * 0.17 + 23));
      state.rise += seconds * look.rise * (1 + 0.3 * drift(state.clock * 0.19 + 61));
      state.clock += seconds;
      for (const front of state.fronts) {
        front.progress = Math.min(1, front.progress + seconds / TRANSITION_SECONDS);
      }
      // A finished front covers everything beneath it.
      const done = state.fronts.findLastIndex((front) => front.progress >= 1);
      if (done >= 0) {
        state.mood = state.fronts[done]!.mood;
        state.fronts = state.fronts.slice(done + 1);
      }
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
