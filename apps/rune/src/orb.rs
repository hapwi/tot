//! Tot's canonical animated astral marble for native Rune (desktop and iPhone).
//!
//! Direct Rust port of `web/src/lib/astral-marble.ts`, paired with the mood, debounce,
//! one-time settle, reduced-motion, and active-window lifecycle from
//! `web/src/lib/companion-mood.ts` and `apps/native/Shared/Features/Companion/CompanionView.swift`.

use crate::{decisions::DecisionState, host::Catalog};
use rune::{Pixels, Tx};
use std::{
    cell::Cell,
    collections::HashSet,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[cfg(feature = "blood-orb")]
mod blood;

/// What the companion marble shows. Each mood follows live evidence, never decoration.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum OrbMood {
    #[default]
    Idle,
    Working,
    Waiting,
    Settled,
}

impl OrbMood {
    fn look(self) -> Look {
        match self {
            Self::Idle => Look {
                spin: 0.22,
                swirl: 0.26,
                rise: 0.03,
                glow: 1.0,
                glass: rgb(0x1e1433),
                mist: rgb(0x7a55c8),
                accent: rgb(0xf0b4ff),
            },
            Self::Working => Look {
                spin: 1.9,
                swirl: 0.8,
                rise: 0.0,
                glow: 1.1,
                glass: rgb(0x0a1b33),
                mist: rgb(0x2b70d6),
                accent: rgb(0x8cf2ff),
            },
            Self::Waiting => Look {
                spin: 0.05,
                swirl: 0.5,
                rise: 0.55,
                glow: 1.05,
                glass: rgb(0x2b1608),
                mist: rgb(0xc86a1c),
                accent: rgb(0xffe08a),
            },
            Self::Settled => Look {
                spin: 0.5,
                swirl: 0.5,
                rise: 0.08,
                glow: 1.2,
                glass: rgb(0x0a2820),
                mist: rgb(0x1f9470),
                accent: rgb(0xc4ff9c),
            },
        }
    }
}

#[derive(Clone, Copy)]
struct Look {
    spin: f64,
    swirl: f64,
    rise: f64,
    glow: f32,
    glass: [f32; 3],
    mist: [f32; 3],
    accent: [f32; 3],
}

const fn rgb(hex: u32) -> [f32; 3] {
    [
        ((hex >> 16) & 255) as f32 / 255.0,
        ((hex >> 8) & 255) as f32 / 255.0,
        (hex & 255) as f32 / 255.0,
    ]
}

const TRANSITION_SECONDS: f64 = 1.1;
const STEPS: usize = 7;
const FRAME_INTERVAL_SECS: f64 = 1.0 / 30.0;
const MAX_STEP_SECS: f64 = 0.09;
const DEFAULT_DISPLAY_PT: f32 = 36.0;
const MIN_RASTER_PX: u32 = 16;
/// Allow 2x resolution even for the 56-point startup orb.
pub const DEFAULT_RASTER_LIMIT: u32 = 112;

pub const SETTLE_SECS: f64 = 2.4;
/// A settle waiting for Tot's report to finish is dropped if it would arrive this late.
pub const SETTLE_WINDOW_SECS: f64 = 90.0;

/// How long a new mood must hold before it shows, matching `companion-mood.ts` and `CompanionActivity`.
pub fn mood_delay_secs(from: OrbMood, to: OrbMood) -> f64 {
    if to == OrbMood::Working {
        if from == OrbMood::Idle { 0.35 } else { 0.20 }
    } else if from == OrbMood::Working {
        0.90
    } else {
        0.25
    }
}

/// Live workspace evidence that drives the companion marble's mood.
#[derive(Clone, Debug, Default)]
pub struct OrbEvidence {
    pub waiting: bool,
    pub working: bool,
    /// `None` before the first live catalog load (prevents a false settle on startup).
    pub finished_runs: Option<HashSet<String>>,
}

impl OrbEvidence {
    pub fn raw_mood(&self) -> OrbMood {
        if self.waiting {
            OrbMood::Waiting
        } else if self.working {
            OrbMood::Working
        } else {
            OrbMood::Idle
        }
    }

    /// Collects mood evidence from Rune's live catalog, decisions, and local deliveries.
    pub fn from_workspace(
        catalog: &Catalog,
        decisions: &DecisionState,
        sending: bool,
        catalog_loaded: bool,
    ) -> Self {
        let mut waiting = decisions.live_decision_count() > 0;
        let mut working = sending;
        let mut finished = catalog_loaded.then(HashSet::new);

        for channel in &catalog.project_bots {
            if let Some(activity) = decisions.reconcile_channel_activity(channel) {
                if is_attention_label(activity) {
                    waiting = true;
                } else if is_working_label(activity) {
                    working = true;
                }
            }
            if channel.working || channel.queued {
                working = true;
            }
            for worker in &channel.workers {
                if let Some(activity) = decisions.reconcile_run_activity(&worker.thread_id, &worker.run)
                {
                    if is_attention_label(activity) {
                        waiting = true;
                    } else if is_working_label(activity) {
                        working = true;
                    }
                }
                if let Some(set) = finished.as_mut()
                    && matches!(worker.run.status.as_str(), "completed" | "succeeded")
                    && let Some(run_id) = worker.run.exact_run_id()
                {
                    set.insert(format!("{}|{}", worker.thread_id, run_id));
                }
            }
        }

        Self {
            waiting,
            working,
            finished_runs: finished,
        }
    }
}

fn is_attention_label(label: &str) -> bool {
    matches!(label, "Needs your response" | "Approval needed")
}

fn is_working_label(label: &str) -> bool {
    matches!(label, "Working" | "Queued" | "Starting" | "Waiting")
}

#[derive(Clone, Copy, Debug)]
struct Front {
    mood: OrbMood,
    progress: f64,
}

#[derive(Clone, Debug)]
struct MarbleMotion {
    spin: f64,
    swirl: f64,
    rise: f64,
    shell: f64,
    clock: f64,
    mood: OrbMood,
    fronts: Vec<Front>,
}

impl MarbleMotion {
    fn new(seed: f64, mood: OrbMood) -> Self {
        Self {
            spin: seed,
            swirl: seed * 1.7,
            rise: 0.0,
            shell: seed * 0.3,
            clock: seed,
            mood,
            fronts: Vec::new(),
        }
    }

    fn set_target(&mut self, mood: OrbMood, moving: bool) {
        let target = self.fronts.last().map_or(self.mood, |f| f.mood);
        if !moving {
            self.mood = mood;
            self.fronts.clear();
        } else if target != mood {
            self.fronts.push(Front {
                mood,
                progress: 0.0,
            });
            if self.fronts.len() > 3 {
                self.mood = self.fronts.remove(0).mood;
            }
        }
    }

    fn step(&mut self, dt_secs: f64, target_mood: OrbMood) {
        let seconds = dt_secs.clamp(0.0, MAX_STEP_SECS);
        let look = target_mood.look();
        let turn = seconds * look.spin * (1.0 + 0.3 * drift(self.clock * 0.21 + 5.0));
        self.spin += turn;
        self.shell -= 0.45 * turn + seconds * 0.15;
        self.swirl += seconds * look.swirl * (1.0 + 0.4 * drift(self.clock * 0.17 + 23.0));
        self.rise += seconds * look.rise * (1.0 + 0.3 * drift(self.clock * 0.19 + 61.0));
        self.clock += seconds;
        for front in &mut self.fronts {
            front.progress = (front.progress + seconds / TRANSITION_SECONDS).min(1.0);
        }
        if let Some(done) = self.fronts.iter().rposition(|f| f.progress >= 1.0) {
            self.mood = self.fronts[done].mood;
            self.fronts.drain(..=done);
        }
    }
}

/// Blend between pseudo-random values so motion can wander without jumping at a boundary.
fn drift(time: f64) -> f64 {
    let step = time.floor();
    let fraction = time - step;
    let ease = fraction * fraction * (3.0 - 2.0 * fraction);
    let sample = |index: f64| {
        let hash = (index * 127.1 + 311.7).sin() * 43758.5453;
        2.0 * (hash - hash.floor()) - 1.0
    };
    (1.0 - ease) * sample(step) + ease * sample(step + 1.0)
}

#[derive(Clone, Copy)]
struct SurfacePixel {
    index: usize,
    alpha: u8,
    samples: [[f32; 3]; STEPS],
    nx: f32,
    ny: f32,
    z: f32,
    step: f32,
    fresnel: f32,
    caustic: f32,
    sheen: f32,
    edge: f32,
}

fn build_surface(size: u32) -> Vec<SurfacePixel> {
    let size_f = size as f32;
    let pixel_radius = size_f / 2.0;
    let mut pixels = Vec::with_capacity(((size * size) as f32 * 0.8) as usize);
    for y in 0..size {
        for x in 0..size {
            let nx = (x as f32 + 0.5 - pixel_radius) / pixel_radius;
            let ny = (pixel_radius - y as f32 - 0.5) / pixel_radius;
            let radius = nx.hypot(ny);
            let coverage = ((1.0 - radius) * pixel_radius + 0.5).min(1.0);
            if coverage <= 0.0 {
                continue;
            }
            let r = radius.min(1.0);
            let z = (1.0 - r * r).max(0.0).sqrt();
            // Refraction bends rays toward the center, magnifying the gas behind the front surface.
            let bend = 0.8 - 0.12 * r * r;
            let mut samples = [[0.0f32; 3]; STEPS];
            for (s, sample) in samples.iter_mut().enumerate() {
                *sample = [
                    nx * bend,
                    ny * bend,
                    z * (0.92 - (1.84 * (s as f32 + 0.5)) / STEPS as f32),
                ];
            }
            // Soft fixed shading from above left gives volume; its caustic gathers lower right.
            let reflection = (-0.42 * nx + 0.56 * ny + 0.71 * z).max(0.0);
            let caustic_dir = (0.6 * nx - 0.8 * ny).max(0.0);
            let ring = (r - 0.76) / 0.14;
            let caustic = caustic_dir * caustic_dir * (-ring * ring).exp();
            let edge_t = ((r - 0.9) / 0.1).max(0.0);
            pixels.push(SurfacePixel {
                index: ((y * size + x) * 4) as usize,
                alpha: (coverage * 255.0).round().clamp(0.0, 255.0) as u8,
                samples,
                nx,
                ny,
                z,
                step: (1.84 * z) / STEPS as f32,
                fresnel: (1.0 - z).powf(2.5),
                caustic,
                sheen: 0.12 * reflection.powi(10),
                edge: edge_t * edge_t,
            });
        }
    }
    pixels
}

fn paint_frame(
    surface: &[SurfacePixel],
    state: &MarbleMotion,
    target_mood: OrbMood,
    development: bool,
    rgba: &mut [u8],
) {
    rgba.fill(0);
    let spin = state.spin as f32;
    let swirl = state.swirl as f32;
    let rise = state.rise as f32;
    let shell = state.shell as f32;
    let clock = state.clock;

    // Tilt the spin axis slowly so the gas never repeats the same pass.
    let tilt = (0.42 + 0.3 * drift(clock * 0.09 + 17.0)) as f32;
    let (sin_spin, cos_spin) = spin.sin_cos();
    let (sin_tilt, cos_tilt) = tilt.sin_cos();

    // The highlight orbits an axis leaning toward the viewer, so it crosses the front, rounds
    // a side foreshortened and returns from the other side.
    let (sin_shell, cos_shell) = shell.sin_cos();
    let hx0 = -0.68 * sin_shell;
    let hz0 = 0.68 * cos_shell;
    let hx = hx0;
    let hy = 0.76 * 0.85 - hz0 * 0.53;
    let hz = 0.76 * 0.53 + hz0 * 0.85;

    // The reflection is a broad soft window, stretched along its path so it curves with the glass.
    let tx = -cos_shell;
    let ty = 0.53 * sin_shell;
    let tz = -0.85 * sin_shell;
    let bx = hy * tz - hz * ty;
    let by = hz * tx - hx * tz;
    let bz = hx * ty - hy * tx;
    let strength = 0.24 + 0.3 * hz.max(0.0);

    let a = swirl;
    let b = swirl * 1.31 + 2.1 + (0.6 * drift(clock * 0.13 + 41.0)) as f32;
    let c = swirl * 0.77 + 4.3;

    let look = target_mood.look();
    let breath = 1.0
        + 0.1
            * (clock * 1.3).sin() as f32
            * if target_mood == OrbMood::Waiting {
                1.0
            } else {
                0.4
            };
    let glow = look.glow * breath;
    let palette = |mood: OrbMood| {
        let mut look = mood.look();
        if development {
            look.glass = rgb(0x30250b);
            look.mist = rgb(0xf5cc37);
            look.accent = rgb(0xffef9b);
        }
        look
    };
    let base = palette(state.mood);

    let mut sweeps: [(Look, f32); 3] = [(base, 0.0); 3];
    let sweep_len = state.fronts.len().min(3);
    for (i, front) in state.fronts.iter().take(sweep_len).enumerate() {
        let p = front.progress as f32;
        let eased = p * p * (3.0 - 2.0 * p);
        sweeps[i] = (palette(front.mood), -1.6 + 3.3 * eased);
    }

    let inv_shoulder = 1.0 / (1.0 - (-1.6f32).exp());

    for p in surface {
        let mut veils = 0.0f32;
        let mut threads = 0.0f32;
        let mut hot = 0.0f32;
        let mut transmit = 1.0f32;

        for s in &p.samples {
            let px = s[0];
            let py = s[1];
            let pz = s[2];
            // Turn about a tilted axis, then lift the field so waiting gas visibly rises.
            let x0 = px * cos_spin + pz * sin_spin;
            let z0 = -px * sin_spin + pz * cos_spin;
            let y = py * cos_tilt - z0 * sin_tilt - rise;
            let z = py * sin_tilt + z0 * cos_tilt;
            // Domain warping folds straight sheets into curling, overlapping veils.
            let mut qx = 1.3 * x0;
            let mut qy = 1.3 * y;
            let mut qz = 1.3 * z;
            qx += 0.62 * (1.4 * qy + a).sin();
            qy += 0.62 * (1.4 * qz + b).sin();
            qz += 0.62 * (1.4 * qx + c).sin();
            qx += 0.32 * (2.3 * qz - b).sin();
            qy += 0.32 * (2.3 * qx + c).sin();
            let sheet = (qx + 0.8 * qy - 0.45 * qz).sin();
            let thread = (1.7 * qy - 1.15 * qz + 0.55 * qx + 1.3).sin();
            // Clear gaps between the veils keep each layer readable through the ones in front.
            let haze = (1.0 / (1.0 + 3.0 * sheet * sheet) - 0.32).max(0.0);
            let veil = 2.2 * haze * haze;
            let filament = (1.0 / (1.0 + 10.0 * thread * thread) - 0.2).max(0.0);
            // The gas gathers around a light inside the marble and thins toward clear glass.
            let radius = px * px + py * py + pz * pz;
            let core = glow / (1.0 + 4.0 * radius);
            let gather_base = (1.0 - 1.1 * radius).max(0.0) * p.step;
            let gather = gather_base * transmit;
            let lit = filament * (0.15 + 0.85 * veil);
            veils += gather * veil * (0.12 + 1.3 * core);
            threads += gather * lit * (0.15 + 1.6 * core);
            hot += gather * lit * core * core;
            transmit *= 1.0 - (gather_base * (1.1 * veil + 0.6 * filament)).min(0.9);
        }

        // Each incoming state advances as a soft, current-shaped front across the sphere.
        let mut glass = base.glass;
        let mut mist = base.mist;
        let mut accent = base.accent;
        if sweep_len > 0 {
            let along = 0.86 * p.nx + 0.3 * p.ny - 0.4 * p.z + 0.14 * (3.0 * p.ny + a).sin();
            for &(sweep_look, edge) in &sweeps[..sweep_len] {
                let mix = ((edge - along) / 0.45 + 0.5).clamp(0.0, 1.0);
                if mix == 0.0 {
                    continue;
                }
                for ch in 0..3 {
                    glass[ch] += (sweep_look.glass[ch] - glass[ch]) * mix;
                    mist[ch] += (sweep_look.mist[ch] - mist[ch]) * mix;
                    accent[ch] += (sweep_look.accent[ch] - accent[ch]) * mix;
                }
            }
        }

        let facing = p.nx * hx + p.ny * hy + p.z * hz;
        let highlight = if facing > 0.0 {
            let along = (p.nx * tx + p.ny * ty + p.z * tz) / 0.55;
            let across = (p.nx * bx + p.ny * by + p.z * bz) / 0.26;
            strength * (3.0 * facing).min(1.0) * (-along * along - across * across).exp()
        } else {
            0.0
        };
        let body = 0.5 + 0.5 * p.z;
        let reflect = 0.4 * p.fresnel;
        let edge = 1.0 - 0.35 * p.edge;
        let light = (p.sheen + highlight).min(1.0);

        for ch in 0..3 {
            let tinted = glass[ch] * body * (0.35 + 0.65 * transmit)
                + 2.2 * veils * mist[ch]
                + 2.4 * threads * accent[ch]
                + 0.8 * hot * (0.5 + 0.5 * accent[ch])
                + reflect * (0.45 * accent[ch] + 0.25)
                + 0.45 * p.caustic * accent[ch];
            // Soft shoulder keeps bright gas from clipping into flat white.
            let mapped = (1.0 - (-1.6 * tinted * edge).exp()) * inv_shoulder;
            rgba[p.index + ch] = (255.0 * (mapped * (1.0 - light) + light))
                .round()
                .clamp(0.0, 255.0) as u8;
        }
        rgba[p.index + 3] = p.alpha;
    }
}

/// CompanionActivity mood state machine: debounces short blips, shows waiting immediately,
/// and pulses `Settled` once for 2.4s when a newly completed run finishes within 90s.
#[derive(Clone, Debug)]
struct MoodTracker {
    shown: Option<OrbMood>,
    pending_target: Option<(OrbMood, f64)>,
    seen_runs: Option<HashSet<String>>,
    pending_completion_at: Option<f64>,
    settle_until: Option<f64>,
}

impl MoodTracker {
    fn new() -> Self {
        Self {
            shown: None,
            pending_target: None,
            seen_runs: None,
            pending_completion_at: None,
            settle_until: None,
        }
    }

    /// Advances the mood state machine and returns `(effective_mood, next_deadline)`.
    fn update(&mut self, now: f64, evidence: &OrbEvidence, moving: bool) -> (OrbMood, Option<f64>) {
        if let Some(next_runs) = &evidence.finished_runs {
            if let Some(previous) = &mut self.seen_runs {
                let has_new = next_runs.iter().any(|sig| !previous.contains(sig));
                if moving && has_new {
                    self.pending_completion_at = Some(now);
                }
                for sig in next_runs {
                    previous.insert(sig.clone());
                }
            } else {
                // First observation is only a baseline, never triggers a settle pulse.
                self.seen_runs = Some(next_runs.clone());
            }
        }

        let raw = evidence.raw_mood();

        // Waiting or reduced/paused motion bypasses debounce and cancels settle immediately.
        if !moving || raw == OrbMood::Waiting {
            self.shown = Some(raw);
            self.pending_target = None;
            self.pending_completion_at = None;
            self.settle_until = None;
            return (raw, None);
        }

        // First observation establishes the baseline mood immediately.
        let current = match self.shown {
            Some(shown) => shown,
            None => {
                self.shown = Some(raw);
                raw
            }
        };

        // Check active settle pulse.
        if let Some(until) = self.settle_until {
            if raw != OrbMood::Idle {
                self.settle_until = None;
            } else if now >= until {
                self.settle_until = None;
                self.shown = Some(OrbMood::Idle);
                self.pending_target = None;
                return (OrbMood::Idle, None);
            } else {
                return (OrbMood::Settled, Some(until));
            }
        }

        // Start a one-time settle pulse when returning to idle with a recent completion.
        if raw == OrbMood::Idle
            && let Some(completed_at) = self.pending_completion_at
        {
            self.pending_completion_at = None;
            if now - completed_at <= SETTLE_WINDOW_SECS {
                let until = now + SETTLE_SECS;
                self.shown = Some(OrbMood::Settled);
                self.pending_target = None;
                self.settle_until = Some(until);
                return (OrbMood::Settled, Some(until));
            }
        }

        if raw == current {
            self.pending_target = None;
            return (current, None);
        }

        // Debounce transitions between non-waiting moods.
        let deadline = match self.pending_target {
            Some((target, due)) if target == raw => due,
            _ => {
                let due = now + mood_delay_secs(current, raw);
                self.pending_target = Some((raw, due));
                due
            }
        };

        if now >= deadline {
            self.shown = Some(raw);
            self.pending_target = None;
            (raw, None)
        } else {
            (current, Some(deadline))
        }
    }
}

/// Owns the live `rune::Pixels` marble texture, shader state, and CompanionActivity lifecycle.
pub struct OrbController {
    pixels: Pixels,
    raster_size: u32,
    raster_limit: u32,
    development: bool,
    #[cfg(feature = "blood-orb")]
    blood: Option<blood::BloodOrb>,
    surface: Vec<SurfacePixel>,
    scratch: Vec<u8>,
    motion: MarbleMotion,
    tracker: MoodTracker,
    effective_mood: OrbMood,
    window_focused: bool,
    window_visible: bool,
    system_reduced_motion: Cell<bool>,
    display_pt: Cell<f32>,
    last_moving: bool,
    last_frame_at: Option<f64>,
    last_painted_mood: OrbMood,
}

impl OrbController {
    pub fn new() -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(173);
        let seed = (nanos as f64 / 1_000_000_000.0) * 512.0;
        Self::with_palette(seed, DEFAULT_RASTER_LIMIT, crate::development_directory().is_some())
    }

    #[cfg(test)]
    pub fn with_seed(seed: f64, raster_limit: u32) -> Self {
        Self::with_palette(seed, raster_limit, false)
    }

    fn with_palette(seed: f64, raster_limit: u32, development: bool) -> Self {
        let initial_size = (DEFAULT_DISPLAY_PT as u32).clamp(MIN_RASTER_PX, raster_limit.max(1));
        let surface = build_surface(initial_size);
        let motion = MarbleMotion::new(seed, OrbMood::Idle);
        let mut orb = Self {
            pixels: Pixels::new(),
            raster_size: initial_size,
            raster_limit: raster_limit.max(1),
            development,
            #[cfg(feature = "blood-orb")]
            blood: None,
            surface,
            scratch: vec![0u8; (initial_size * initial_size * 4) as usize],
            motion,
            tracker: MoodTracker::new(),
            effective_mood: OrbMood::Idle,
            window_focused: true,
            window_visible: true,
            system_reduced_motion: Cell::new(false),
            display_pt: Cell::new(DEFAULT_DISPLAY_PT),
            last_moving: false,
            last_frame_at: None,
            last_painted_mood: OrbMood::Idle,
        };
        orb.paint(OrbMood::Idle);
        orb
    }

    /// The live RGBA pixel handle to pass to `el().pixels_fit(s.orb.pixels(), SurfaceFit::Fit)`.
    pub fn pixels(&self) -> &Pixels {
        &self.pixels
    }

    /// Current effective mood shown by the marble.
    #[allow(dead_code)]
    pub fn mood(&self) -> OrbMood {
        self.effective_mood
    }

    /// Whether the marble is currently animating (active window + visible + motion allowed).
    pub fn is_moving(&self, motion_preference: bool) -> bool {
        motion_preference
            && !self.system_reduced_motion.get()
            && self.window_focused
            && self.window_visible
            && self.display_pt.get() > 0.
    }

    /// Called at the start of `view()` with Rune's system reduced-motion setting.
    pub fn begin_view(&self, system_reduced_motion: bool) {
        self.system_reduced_motion.set(system_reduced_motion);
        self.display_pt.set(0.0);
    }

    /// Called when an orb element is laid out at `size_pt` points, so the backing raster
    /// stays crisp at the largest visible orb size on screen.
    pub fn observe_display_pt(&self, size_pt: f32) {
        if size_pt.is_finite() && size_pt > self.display_pt.get() {
            self.display_pt.set(size_pt);
        }
    }

    /// Hook for `App::on_focus`. Pauses motion when unfocused and wakes immediately on resume.
    pub fn set_focused(&mut self, focused: bool, tx: &mut Tx) {
        if self.window_focused != focused {
            self.window_focused = focused;
            self.last_frame_at = None;
            tx.request_poll();
        }
    }

    /// Hook for `App::on_visibility`. Pauses motion when hidden/occluded and wakes on return.
    pub fn set_visible(&mut self, visible: bool, tx: &mut Tx) {
        if self.window_visible != visible {
            self.window_visible = visible;
            self.last_frame_at = None;
            tx.request_poll();
        }
    }

    /// Advances mood, transitions, and animation frames. Returns the next wake duration needed
    /// by the orb (`None` when resting/static so the app stays idle).
    pub fn poll(
        &mut self,
        now: f64,
        evidence: &OrbEvidence,
        motion_preference: bool,
        scale: f32,
    ) -> Option<Duration> {
        let moving = self.is_moving(motion_preference);
        let (mood, mood_deadline) = self.tracker.update(now, evidence, moving);
        self.effective_mood = mood;
        self.motion.set_target(mood, moving);
        let interval = FRAME_INTERVAL_SECS;
        #[cfg(feature = "blood-orb")]
        let interval = if self.blood.as_ref().is_some_and(|b| b.falling(self.motion.clock)) {
            1. / 60.
        } else {
            interval
        };

        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        let pt = self.display_pt.get();
        let target_pt = if pt > 0.0 { pt } else { DEFAULT_DISPLAY_PT };
        let desired_size = (target_pt * scale)
            .round()
            .clamp(MIN_RASTER_PX as f32, self.raster_limit as f32) as u32;
        let resized = self.ensure_size(desired_size);

        let mut should_paint = resized || self.last_painted_mood != mood;

        if moving {
            if !self.last_moving {
                // Resuming from paused/static: start the clock cleanly without a jump.
                self.last_frame_at = Some(now);
                should_paint = true;
            } else if let Some(last) = self.last_frame_at {
                let elapsed = (now - last).max(0.0);
                if elapsed >= interval - 0.001 {
                    self.motion.step(elapsed, mood);
                    self.last_frame_at = Some(now);
                    should_paint = true;
                }
            } else {
                self.last_frame_at = Some(now);
                should_paint = true;
            }
        } else {
            if self.last_moving {
                // Transitioned to static/reduced-motion/unfocused: snap fronts and paint once.
                should_paint = true;
            }
            self.last_frame_at = None;
        }
        self.last_moving = moving;

        if should_paint {
            self.paint(mood);
        }

        if moving {
            let next_frame = match self.last_frame_at {
                Some(last) => (interval - (now - last).max(0.0)).max(0.004),
                None => interval,
            };
            let wait = mood_deadline
                .map(|due| (due - now).max(0.001).min(next_frame))
                .unwrap_or(next_frame);
            Some(Duration::from_secs_f64(wait))
        } else {
            None
        }
    }

    fn ensure_size(&mut self, size: u32) -> bool {
        if self.raster_size == size {
            return false;
        }
        self.raster_size = size;
        self.surface = build_surface(size);
        self.scratch.resize((size * size * 4) as usize, 0);
        true
    }

    fn paint(&mut self, mood: OrbMood) {
        let len = (self.raster_size * self.raster_size * 4) as usize;
        let mut buf = if self.scratch.len() == len {
            std::mem::take(&mut self.scratch)
        } else {
            vec![0u8; len]
        };
        #[cfg(feature = "blood-orb")]
        let painted = match &mut self.blood {
            Some(orb) => orb.paint(&self.motion, self.raster_size, &mut buf),
            None => blood::marble(&self.motion, self.raster_size, &mut buf),
        };
        #[cfg(not(feature = "blood-orb"))]
        let painted = false;
        if !painted {
            paint_frame(&self.surface, &self.motion, mood, self.development, &mut buf);
        }
        self.scratch = self.pixels.replace(self.raster_size, self.raster_size, buf);
        self.last_painted_mood = mood;
    }

    #[cfg(test)]
    pub(crate) fn snapshot_rgba(&self) -> (u32, Vec<u8>) {
        (self.raster_size, self.pixels.rgba())
    }

    #[cfg(test)]
    pub(crate) fn set_system_reduced_motion_for_test(&self, reduced: bool) {
        self.system_reduced_motion.set(reduced);
    }

    #[cfg(test)]
    pub(crate) fn set_window_active_for_test(&mut self, focused: bool, visible: bool) {
        self.window_focused = focused;
        self.window_visible = visible;
        self.last_frame_at = None;
    }
}

impl Default for OrbController {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mean_rgb_inside(size: u32, rgba: &[u8]) -> [f64; 3] {
        let mut sums = [0.0f64; 3];
        let mut count = 0.0f64;
        for chunk in rgba.chunks_exact(4) {
            if chunk[3] > 200 {
                sums[0] += chunk[0] as f64;
                sums[1] += chunk[1] as f64;
                sums[2] += chunk[2] as f64;
                count += 1.0;
            }
        }
        assert!(count > 0.0, "sphere must have opaque interior pixels");
        let _ = size;
        [sums[0] / count, sums[1] / count, sums[2] / count]
    }

    fn pixel_diff(a: &[u8], b: &[u8]) -> u64 {
        a.iter()
            .zip(b.iter())
            .map(|(&x, &y)| x.abs_diff(y) as u64)
            .sum()
    }

    #[test]
    fn classic_development_marble_stays_yellow_in_every_mood() {
        let size = 32;
        let surface = build_surface(size);
        for mood in [OrbMood::Idle, OrbMood::Working, OrbMood::Waiting, OrbMood::Settled] {
            let mut pixels = vec![0; (size * size * 4) as usize];
            paint_frame(&surface, &MarbleMotion::new(42., mood), mood, true, &mut pixels);
            let [r, g, b] = mean_rgb_inside(size, &pixels);
            assert!(r > g && g > b, "{mood:?} should stay yellow: {r}, {g}, {b}");
        }
    }

    #[cfg(feature = "blood-orb")]
    #[test]
    fn blood_orb_moves_and_pauses_with_the_window() {
        let mut orb = OrbController::with_palette(0., DEFAULT_RASTER_LIMIT, true);
        orb.toggle_blood_mode();
        let evidence = OrbEvidence::default();
        assert!(orb.poll(0., &evidence, true, 2.).is_some());
        let (size, first) = orb.snapshot_rgba();
        let [r, g, b] = mean_rgb_inside(size, &first);
        assert!(r > 2. * g && r > 2. * b && first[3] == 0);
        orb.poll(0.08, &evidence, true, 2.);
        let moving = orb.snapshot_rgba().1;
        assert!(pixel_diff(&first, &moving) > 0);
        orb.set_window_active_for_test(false, true);
        assert!(orb.poll(2., &evidence, true, 2.).is_none());
        assert_eq!(moving, orb.snapshot_rgba().1);
        orb.set_window_active_for_test(true, true);
        orb.begin_view(true);
        assert!(orb.poll(3., &evidence, true, 2.).is_none());
        assert_eq!(moving, orb.snapshot_rgba().1);
    }

    #[test]
    fn shader_renders_distinct_mood_palettes_with_transparent_corners() {
        let size = 64;
        let surface = build_surface(size);
        let render = |mood: OrbMood| {
            let motion = MarbleMotion::new(42.0, mood);
            let mut buf = vec![0u8; (size * size * 4) as usize];
            paint_frame(&surface, &motion, mood, false, &mut buf);
            // Corner pixel must be transparent; center pixel must be opaque.
            assert_eq!(buf[3], 0, "top-left corner should stay transparent");
            let center = (((size / 2) * size + (size / 2)) * 4) as usize;
            assert_eq!(buf[center + 3], 255, "center should be opaque");
            mean_rgb_inside(size, &buf)
        };

        let idle = render(OrbMood::Idle);
        let working = render(OrbMood::Working);
        let waiting = render(OrbMood::Waiting);
        let settled = render(OrbMood::Settled);

        // Idle is violet (blue > green, red > green); working is cyan/blue (blue > red);
        // waiting is warm amber (red > blue); settled is emerald (green > red).
        assert!(idle[2] > idle[1], "idle should be violet-shifted: {idle:?}");
        assert!(working[2] > working[0], "working should be blue/cyan-shifted: {working:?}");
        assert!(waiting[0] > waiting[2], "waiting should be amber-shifted: {waiting:?}");
        assert!(settled[1] > settled[0], "settled should be green-shifted: {settled:?}");
    }

    #[test]
    fn animation_steps_produce_flowing_highlight_and_gas_motion() {
        let mut orb = OrbController::with_seed(12.5, DEFAULT_RASTER_LIMIT);
        let ev = OrbEvidence::default();
        let wake0 = orb.poll(0.0, &ev, true, 2.0);
        assert!(wake0.is_some(), "moving orb should schedule 30 Hz wake");
        let (size0, frame0) = orb.snapshot_rgba();
        assert_eq!(size0, 72, "36pt @ 2x should rasterize at 72px");

        // Advance several 30 Hz frames so the shell highlight orbits and gas turns.
        let mut t = 0.0;
        for _ in 0..12 {
            t += 0.04;
            let wake = orb.poll(t, &ev, true, 2.0);
            assert!(wake.is_some());
        }
        let (size1, frame1) = orb.snapshot_rgba();
        assert_eq!(size1, size0);
        assert!(
            pixel_diff(&frame0, &frame1) > 10_000,
            "consecutive animated frames must visibly flow"
        );
    }

    #[test]
    fn reduced_motion_and_inactive_window_pause_and_snap_without_wakes() {
        let mut orb = OrbController::with_seed(10.0, DEFAULT_RASTER_LIMIT);
        let working = OrbEvidence {
            waiting: false,
            working: true,
            finished_runs: None,
        };
        assert!(orb.poll(0.0, &working, true, 2.0).is_some());

        // User disables motion preference -> static frame, no wake.
        assert!(orb.poll(0.1, &working, false, 2.0).is_none());
        let (_, static_a) = orb.snapshot_rgba();
        assert!(orb.poll(0.5, &working, false, 2.0).is_none());
        let (_, static_b) = orb.snapshot_rgba();
        assert_eq!(static_a, static_b, "disabled motion must stay completely still");

        // System reduced motion overrides motion_preference = true.
        orb.set_system_reduced_motion_for_test(true);
        assert!(orb.poll(1.0, &working, true, 2.0).is_none());
        orb.set_system_reduced_motion_for_test(false);

        // Unfocused or hidden window pauses animation and drops 30 Hz wakes.
        orb.set_window_active_for_test(false, true);
        assert!(orb.poll(1.5, &working, true, 2.0).is_none());
        orb.set_window_active_for_test(true, false);
        assert!(orb.poll(2.0, &working, true, 2.0).is_none());

        // Active & visible window resumes animation cleanly.
        orb.set_window_active_for_test(true, true);
        assert!(orb.poll(2.5, &working, true, 2.0).is_some());
    }

    #[test]
    fn companion_activity_debounces_work_shows_waiting_immediately_and_settles_once() {
        let mut orb = OrbController::with_seed(5.0, DEFAULT_RASTER_LIMIT);
        let idle_baseline = OrbEvidence {
            waiting: false,
            working: false,
            finished_runs: Some(HashSet::from(["t1|r0".into()])),
        };
        // Initial observation establishes baseline without triggering settle.
        orb.poll(0.0, &idle_baseline, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Idle);

        // Entering working waits 350ms from idle.
        let working = OrbEvidence {
            waiting: false,
            working: true,
            finished_runs: Some(HashSet::from(["t1|r0".into()])),
        };
        orb.poll(1.0, &working, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Idle);
        orb.poll(1.2, &working, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Idle);
        orb.poll(1.36, &working, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Working);

        // Waiting bypasses debounce immediately.
        let waiting = OrbEvidence {
            waiting: true,
            working: true,
            finished_runs: Some(HashSet::from(["t1|r0".into()])),
        };
        orb.poll(1.4, &waiting, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Waiting);

        // New finished run + return to idle triggers the 2.4s Settled pulse once.
        let done = OrbEvidence {
            waiting: false,
            working: false,
            finished_runs: Some(HashSet::from(["t1|r0".into(), "t1|r1".into()])),
        };
        orb.poll(2.0, &done, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Settled);
        orb.poll(4.0, &done, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Settled);
        orb.poll(4.45, &done, true, 1.0);
        assert_eq!(orb.mood(), OrbMood::Idle);
    }

    #[test]
    fn raster_limit_caps_high_dpi_size_at_112px() {
        let mut orb = OrbController::with_seed(1.0, DEFAULT_RASTER_LIMIT);
        orb.begin_view(false);
        orb.observe_display_pt(56.0);
        orb.poll(0.0, &OrbEvidence::default(), false, 3.0);
        let (size, _) = orb.snapshot_rgba();
        assert_eq!(size, 112);
    }

    #[test]
    fn workspace_evidence_maps_waiting_working_and_completed_runs() {
        let catalog: Catalog = serde_json::from_value(serde_json::json!({
            "projectBots": [{
                "id": "tot",
                "name": "Tot",
                "threadId": "bot-1",
                "working": false,
                "workers": [{
                    "threadId": "w-1",
                    "title": "Build",
                    "status": "completed",
                    "runId": "run-7"
                }]
            }]
        }))
        .unwrap();
        let host = crate::host::Host::new(
            crate::host::Connection {
                endpoint: "http://127.0.0.1:1".into(),
                instance_id: String::new(),
                access_token: String::new(),
            },
            None,
        )
        .unwrap();
        let decisions = DecisionState::new(host, false);

        // Before first catalog sync, finished_runs is None.
        let unprimed = OrbEvidence::from_workspace(&catalog, &decisions, false, false);
        assert!(unprimed.finished_runs.is_none());
        assert_eq!(unprimed.raw_mood(), OrbMood::Idle);

        // After catalog sync, completed worker run is recorded as a settle signature.
        let primed = OrbEvidence::from_workspace(&catalog, &decisions, false, true);
        assert!(
            primed
                .finished_runs
                .as_ref()
                .is_some_and(|s| s.contains("w-1|run-7"))
        );

        // Local delivery marks working.
        let sending = OrbEvidence::from_workspace(&catalog, &decisions, true, true);
        assert_eq!(sending.raw_mood(), OrbMood::Working);

        // Stale channel.attention without a verified live decision stays Working (not Waiting).
        let stale_catalog: Catalog = serde_json::from_value(serde_json::json!({
            "projectBots": [{
                "id": "tot",
                "name": "Tot",
                "attention": "approval",
                "working": true,
                "workers": []
            }]
        }))
        .unwrap();
        let stale = OrbEvidence::from_workspace(&stale_catalog, &decisions, false, true);
        assert_eq!(stale.raw_mood(), OrbMood::Working);

        // Verified live coordinator/worker decision marks Waiting immediately.
        let mut live_decisions = decisions;
        let coord: crate::host::CoordinatorStatus = serde_json::from_value(serde_json::json!({
            "backend": "tot-t3",
            "session": {
                "id": "s1",
                "state": "waiting",
                "environmentId": "env-1",
                "threadId": "coord-1",
                "activeRunId": "run-9"
            },
            "pending": [{
                "key": "perm-1",
                "kind": "permission",
                "status": "pending",
                "live": true,
                "summary": "Approve deploy check"
            }]
        }))
        .unwrap();
        live_decisions.apply_snapshot(
            crate::host::DecisionsSnapshot {
                pending_inputs: Ok(Vec::new()),
                coordinator: Ok(coord),
            },
            &stale_catalog,
        );
        let waiting = OrbEvidence::from_workspace(&stale_catalog, &live_decisions, false, true);
        assert_eq!(waiting.raw_mood(), OrbMood::Waiting);
    }

    #[test]
    fn headless_view_renders_orb_and_preserves_tot_project_icon_distinction() {
        let host = crate::host::Host::new(
            crate::host::Connection {
                endpoint: "http://127.0.0.1:1".into(),
                instance_id: String::new(),
                access_token: String::new(),
            },
            None,
        )
        .unwrap();
        let client = crate::desktop_surfaces::DesktopClient::new(
            "http://127.0.0.1:1",
            "",
            "",
            None,
            None,
        )
        .unwrap();
        let mut state = crate::State::new(host, client, false, true);
        state.catalog = serde_json::from_value(serde_json::json!({
            "projectBots": [{
                "id": "tot-project",
                "name": "Tot",
                "projectId": "proj-tot",
                "threadId": "bot-tot",
                "workers": []
            }]
        }))
        .unwrap();

        let mut rt = rune::Runtime::new(state, crate::workspace_view::view, (960.0, 680.0), rune::Env::new(true, 2.0));
        rt.frame(0.0);
        // View ran: orb observed display size and reduced motion = false.
        assert!(rt.state.orb.is_moving(true));

        let has_key = |key: &str| rt.elements().iter().any(|e| e.key.as_deref() == Some(key));
        assert!(has_key("main"), "Tot chat orb row must be present");
        assert!(
            has_key("channel/tot-project")
                || rt
                    .elements()
                    .iter()
                    .any(|e| e.key.as_deref().is_some_and(|k| k.contains("tot-project"))),
            "Tot project channel must stay distinct from Tot chat orb"
        );

        #[cfg(feature = "blood-orb")]
        {
            assert!(!rt.state.orb.blood_mode());
            crate::tests::press(&mut rt, "blood-mode");
            assert!(rt.state.orb.blood_mode());
            crate::tests::settle(&mut rt);
            let rect = |key: &str| rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            let [x, y, _, h] = rect("main");
            let [left, top, width, _] = rect("dev-button-seep");
            let [corner, edge, strip, _] = rect("dev-button-corner");
            assert!((left + 8. - x).abs() < 1.);
            assert!((top + 14. - y - h).abs() < 1.);
            assert!((left + width - corner - strip).abs() < 1. && (top - edge).abs() < 1.);
            let start = rt.state.orb.motion.clock;
            rt.update(|s, _| {
                s.orb.motion.clock = start + 4.8;
                s.orb.paint(OrbMood::Idle);
            });
            rt.frame(0.05);
            crate::tests::capture_surface(&mut rt, "dev-sidebar-paint", 1920, 1360);
            rt.update(|s, _| {
                s.orb.motion.clock += 28.;
                s.orb.paint(OrbMood::Idle);
            });
            crate::tests::settle(&mut rt);
            assert!(crate::tests::find(&rt, "dev-button-seep").is_some());
            assert!(crate::tests::find(&rt, "dev-button-overhang").is_some());
            assert!(crate::tests::find(&rt, "dev-button-fall").is_none());
            assert!(crate::tests::find(&rt, "dev-button-corner").is_none());
            crate::tests::press(&mut rt, "open-personas");
            crate::tests::settle(&mut rt);
            assert!(rt.state.show_personas);
            assert!(crate::tests::find(&rt, "dev-button-seep").is_none());
            assert!(crate::tests::find(&rt, "dev-button-corner").is_none());
            rt.pointer_down(x + 22., y + h * 0.5);
            rt.pointer_up(x + 22., y + h * 0.5);
            crate::tests::settle(&mut rt);
            assert!(!rt.state.show_personas && matches!(rt.state.page, crate::Page::Main));
            assert!(crate::tests::find(&rt, "dev-button-seep").is_some());
            crate::tests::press(&mut rt, "blood-mode");
            assert!(!rt.state.orb.blood_mode());
        }

        rt.set_viewport((430., 680.), 2.);
        rt.update(|s, _| {
            s.sidebar = false;
            s.page = crate::Page::Project("tot-project".into());
        });
        rt.frame(0.1);
        assert_eq!(rt.state.orb.display_pt.get(), 0.);
        assert!(rt.state.orb.poll(1., &OrbEvidence::default(), true, 2.).is_none());
        rt.update(|s, _| s.page = crate::Page::Main);
        rt.frame(0.1);
        assert!(rt.state.orb.poll(2., &OrbEvidence::default(), true, 2.).is_some());

        // Enabling system reduced motion pauses orb motion on the next view pass.
        rt.set_system_reduced_motion(true);
        rt.invalidate();
        rt.frame(0.1);
        assert!(!rt.state.orb.is_moving(true));
    }
}
