//! Lightweight activity indicators, truthful running-state classification, and
//! motion/visibility-aware animation for Rune.
//!
//! Renders a restrained tapered-sweep glyph on a fine inset circular track (distinct from
//! Tot's canonical astral marble in `orb.rs`) for the active conversation.

use crate::{
    Page,
    appearance::ThemeColors,
    decisions::DecisionState,
    host::{Catalog, Channel, CoordinatorSession, CoordinatorStatus, Host, Run},
    icons,
};
use rune::{Color, El, Latest, Pixels, SurfaceFit, Tx, Waker, el, icon};
use std::{
    cell::{Cell, RefCell},
    f32::consts::{PI, TAU},
    time::Duration,
};

const GLYPH_PX: u32 = 48;
const SPINNER_PERIOD_SECS: f32 = 1.35;
const ORBIT_PERIOD_SECS: f32 = 2.7;
const ORBIT_FRAME: Duration = Duration::from_millis(16);
const FRAME_INTERVAL: Duration = Duration::from_millis(33);
const STATIC_PHASE: f32 = 0.875; // Resting tip near upper-right (~1:30 o'clock).

/// After the host accepts a message, how long its page's run state is read quickly, and how
/// often. Enough for a run to start; then the ordinary read cadence takes over.
const STARTUP_WATCH_SECS: f64 = 12.0;
const STARTUP_READ_SECS: f64 = 0.45;

/// Returns `true` only when a worker run is actively executing (never for pending, queued,
/// starting, waiting, paused, finished, failed, or stopped runs, nor when awaiting attention).
pub fn run_is_working(thread_id: &str, run: &Run, decisions: &DecisionState) -> bool {
    decisions.reconcile_run_activity(thread_id, run) == Some("Working")
}

/// Returns `true` only when a project bot itself is actively executing (never for queued or
/// attention-blocked channels).
pub fn channel_bot_is_working(channel: &Channel, decisions: &DecisionState) -> bool {
    channel.threads.iter().find(|t| Some(t.thread_id.as_str()) == channel.thread_id.as_deref())
        .and_then(|t| t.executing)
        .unwrap_or(channel.working)
        && channel.thread_id.as_deref().is_none_or(|thread| decisions.live_attention_for_thread(thread).is_none())
}

/// Returns `true` only when Tot's primary coordinator session is actively executing and not
/// blocked on a live coordinator decision. A non-blocking card leaves the run working.
pub fn coordinator_is_working(
    session: Option<&CoordinatorSession>,
    decisions: &DecisionState,
) -> bool {
    let Some(session) = session else {
        return false;
    };
    if !session.executing.unwrap_or(matches!(session.state.as_str(), "running" | "in_progress")) {
        return false;
    }
    !coordinator_needs_attention(decisions)
}

pub fn coordinator_needs_attention(decisions: &DecisionState) -> bool {
    decisions.items.iter().any(|card| {
        card.id.owner == crate::decisions::DecisionOwner::Coordinator
            && card.blocking
            && card.availability.is_live_pending()
    })
}

pub(crate) fn main_bot_is_working(s: &crate::State) -> bool {
    coordinator_is_working(s.activity.coordinator_session(), &s.decisions)
        || s.main_send_phase() == Some(crate::host::SendPhase::Working)
}

pub(crate) fn project_bot_status(s: &crate::State, channel: &Channel) -> Option<&'static str> {
    if s.catalog_error.is_some() { return None; }
    channel.thread_id.as_deref().and_then(|id| s.decisions.live_attention_for_thread(id))
        .or_else(|| channel_bot_is_working(channel, &s.decisions).then_some("Working"))
        .or_else(|| channel.queued.then_some("Queued"))
        .or_else(|| channel.starting.then_some("Starting"))
}

/// Resolves the sidebar trailing status for a project row.
///
/// Priority:
/// 1. Live attention on the project or any of its workers (never masked by working).
/// 2. Actually running project bot OR any actually running worker (`"Working"`).
/// 3. Project starting or queued (neither implies provider execution).
/// 4. Non-running worker activity such as Paused / Waiting / Queued (static — never working).
pub fn channel_sidebar_status(channel: &Channel, decisions: &DecisionState) -> Option<&'static str> {
    if let Some(att) = decisions.live_attention_for_channel(channel) {
        return Some(att);
    }
    if let Some(att) = channel
        .workers
        .iter()
        .find_map(|w| decisions.live_attention_for_thread(&w.thread_id))
    {
        return Some(att);
    }
    if channel.working
        || channel
            .workers
            .iter()
            .any(|w| run_is_working(&w.thread_id, &w.run, decisions))
    {
        return Some("Working");
    }
    if channel.queued {
        return Some("Queued");
    }
    if channel.starting {
        return Some("Starting");
    }
    channel
        .workers
        .iter()
        .find_map(|w| decisions.reconcile_run_activity(&w.thread_id, &w.run))
}

/// Whether the currently viewed conversation thread is actively running.
pub fn active_thread_working(
    page: &Page,
    catalog: &Catalog,
    decisions: &DecisionState,
    coordinator: Option<&CoordinatorSession>,
) -> bool {
    match page {
        Page::Main => coordinator_is_working(coordinator, decisions),
        Page::Project(id) => catalog
            .project_bots
            .iter()
            .find(|c| c.id == *id)
            .is_some_and(|c| channel_bot_is_working(c, decisions)),
        Page::Persona { id, thread } => catalog.personas.iter().find(|p| p.id == *id)
            .and_then(|p| {
                let id = thread.as_deref().or(p.thread_id.as_deref())?;
                p.threads.iter().find(|t| t.thread_id == id)
            }).is_some_and(|t| t.executing == Some(true) && decisions.live_attention_for_thread(&t.thread_id).is_none()),
        Page::Worker { project, thread } => catalog
            .project_bots
            .iter()
            .find(|c| c.id == *project)
            .and_then(|c| c.workers.iter().find(|w| w.thread_id == *thread))
            .is_some_and(|w| run_is_working(&w.thread_id, &w.run, decisions)),
        Page::WorkerReference { .. } => false,
    }
}

pub(crate) struct ComposerActivity {
    pub reply: Option<crate::host::SendPhase>,
    pub workers: Option<usize>,
}

impl ComposerActivity {
    pub fn has_workers(&self) -> bool {
        self.workers.is_some_and(|count| count > 0)
    }

    pub fn spinning(&self) -> bool {
        use crate::host::SendPhase;
        matches!(self.reply, Some(SendPhase::Starting | SendPhase::Working)) || self.has_workers()
    }

    pub fn reply_label(&self) -> Option<&'static str> {
        use crate::host::SendPhase;
        Some(match self.reply? {
            SendPhase::Queued => "Queued on host",
            SendPhase::Starting => "Starting",
            SendPhase::Working => "Working",
            SendPhase::Unconfirmed => "Delivery unconfirmed",
            SendPhase::Sending | SendPhase::Received | SendPhase::Unknown => return None,
        })
    }

    pub fn worker_label(&self) -> Option<String> {
        match self.workers {
            None => Some("Worker status unavailable".into()),
            Some(0) => None,
            Some(1) => Some("1 worker in progress".into()),
            Some(count) => Some(format!("{count} workers in progress")),
        }
    }
}

pub(crate) fn composer_activity(s: &crate::State) -> ComposerActivity {
    let catalog = &s.catalog;
    let decisions = &s.decisions;
    let catalog_current = s.catalog_error.is_none();
    let page = &s.page;
    let project = match page {
        Page::Project(id) => catalog.project_bots.iter().find(|p| p.id == *id),
        _ => None,
    };
    let thread = match page {
        Page::Project(_) => project.and_then(|p| p.thread_id.as_deref()),
        Page::Persona { id, thread } => thread.as_deref().or_else(|| {
            catalog.personas.iter().find(|p| p.id == *id)?.thread_id.as_deref()
        }),
        _ => None,
    };
    let working = match page {
        Page::Main => main_bot_is_working(s),
        _ => catalog_current && active_thread_working(page, catalog, decisions, s.activity.coordinator_session()),
    };
    let worker_scope = matches!(page, Page::Main) || project.is_some() || thread.is_some();
    let workers = if !worker_scope {
        Some(0)
    } else if !catalog_current || catalog.activity_workers_current == Some(false) {
        None
    } else if let Some(workers) = &catalog.activity_workers {
        Some(workers.iter().filter(|worker| {
            (matches!(page, Page::Main) || Some(worker.root_thread_id.as_str()) == thread)
                && decisions.live_attention_for_thread(&worker.thread_id).is_none()
        }).count())
    } else {
        Some(catalog.project_bots.iter()
            .filter(|p| matches!(page, Page::Main) || project.is_some_and(|selected| selected.id == p.id))
            .flat_map(|p| &p.workers)
            .filter(|w| run_is_working(&w.thread_id, &w.run, decisions))
            .map(|w| w.thread_id.as_str()).collect::<std::collections::HashSet<_>>().len())
    };
    use crate::host::SendPhase;
    // Project messages have their own receipts. Do not wait for the running
    // catalog update or borrow an unrelated Main conversation's send state.
    let phase = if matches!(page, Page::Project(_)) {
        s.send_started.get(page).and_then(|send| match send.receipt_phase {
            Some(SendPhase::Unconfirmed) => Some(SendPhase::Unconfirmed),
            _ if !s.thread_starting() => None,
            Some(SendPhase::Queued) => Some(SendPhase::Queued),
            Some(SendPhase::Working) => Some(SendPhase::Working),
            _ => Some(SendPhase::Starting),
        })
    } else {
        s.main_send_phase()
    };
    let reply = match phase {
        phase @ Some(SendPhase::Queued | SendPhase::Unconfirmed) => phase,
        _ if working || phase == Some(SendPhase::Working) => Some(SendPhase::Working),
        Some(SendPhase::Starting) if matches!(page, Page::Project(_)) => Some(SendPhase::Starting),
        Some(SendPhase::Starting) => Some(SendPhase::Working),
        Some(SendPhase::Sending | SendPhase::Received) if s.main_send_optimistically_working() =>
            Some(SendPhase::Working),
        _ => None,
    };
    ComposerActivity { reply, workers }
}

/// Visual parameters that determine whether the cached spinner raster needs repainting.
#[derive(Clone, Copy, PartialEq)]
struct PaintKey {
    dark: bool,
    working: [u8; 4],
    muted: [u8; 4],
    phase_quant: u16,
    moving: bool,
}

impl PaintKey {
    fn new(c: &ThemeColors, phase: f32, moving: bool) -> Self {
        let q = |color: Color| {
            [
                (color.r.clamp(0.0, 1.0) * 255.0).round() as u8,
                (color.g.clamp(0.0, 1.0) * 255.0).round() as u8,
                (color.b.clamp(0.0, 1.0) * 255.0).round() as u8,
                (color.a.clamp(0.0, 1.0) * 255.0).round() as u8,
            ]
        };
        Self {
            dark: c.dark,
            working: q(c.working),
            muted: q(c.muted),
            phase_quant: ((phase.rem_euclid(1.0) * 360.0).round() as u16) % 360,
            moving,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct UpdateRingKey {
    dark: bool,
    color: [u8; 4],
    /// `Some(0..=100)` for a determinate progress ring; `None` for the indeterminate spinner.
    progress: Option<u8>,
    phase_quant: u16,
    moving: bool,
}

/// Owns animation phase, reduced-motion / hidden-window gating, coordinator running state,
/// and the rasterized tapered-sweep glyph buffer.
pub struct ActivityState {
    pixels: Pixels,
    orbit: Pixels,
    scratch: Vec<u8>,
    last_paint: Option<PaintKey>,
    update_ring: RefCell<Option<(UpdateRingKey, Pixels)>>,
    spinner_phase: f32,
    orbit_phase: f32,
    orbit_visible: Cell<bool>,
    last_tick: Option<f64>,
    window_visible: bool,
    system_reduced_motion: Cell<bool>,
    animating: bool,
    coordinator_job: Latest<Result<CoordinatorStatus, String>>,
    coordinator_session: Option<CoordinatorSession>,
    pub(crate) prompt_suggestion: Option<crate::host::PromptSuggestion>,
    startup: Option<StartupWatch>,
}

/// A page whose message the host just accepted, read quickly until its run is confirmed
/// working or the bounded window ends.
struct StartupWatch {
    page: Page,
    until: f64,
    next_read: f64,
}

impl Default for ActivityState {
    fn default() -> Self {
        Self::new()
    }
}

impl ActivityState {
    pub fn new() -> Self {
        let defaults = ThemeColors::new(true);
        let len = (GLYPH_PX * GLYPH_PX * 4) as usize;
        let mut buf = vec![0u8; len];
        paint_tapered_sweep(&defaults, STATIC_PHASE, false, &mut buf);
        let pixels = Pixels::from_rgba(GLYPH_PX, GLYPH_PX, buf);
        let mut orbit = vec![0; len];
        paint_orbit(&defaults, STATIC_PHASE, &mut orbit);
        Self {
            pixels,
            orbit: Pixels::from_rgba(GLYPH_PX, GLYPH_PX, orbit),
            scratch: Vec::new(),
            last_paint: Some(PaintKey::new(&defaults, STATIC_PHASE, false)),
            update_ring: RefCell::new(None),
            spinner_phase: STATIC_PHASE,
            orbit_phase: STATIC_PHASE,
            orbit_visible: Cell::new(false),
            last_tick: None,
            window_visible: true,
            system_reduced_motion: Cell::new(false),
            animating: false,
            coordinator_job: Latest::default(),
            coordinator_session: None,
            prompt_suggestion: None,
            startup: None,
        }
    }

    pub fn set_waker(&mut self, waker: Waker) {
        self.coordinator_job.set_waker(waker);
    }

    /// Requests a coordinator status refresh when idle, so `Page::Main` tracks live running state.
    pub fn coordinator_read_pending(&self) -> bool {
        self.coordinator_job.is_pending()
    }

    pub fn refresh_coordinator_if_idle(&self, host: &Host) {
        if !self.coordinator_job.is_pending() {
            let host = host.clone();
            self.coordinator_job
                .request((), move |_| host.coordinator_status());
        }
    }

    /// Called at the start of `view()` with Rune's effective reduced-motion flag.
    pub fn begin_view(&self, reduced_motion: bool) {
        self.orbit_visible.set(false);
        self.system_reduced_motion.set(reduced_motion);
    }

    /// Hook for `App::on_visibility`. Pauses animation when the window is hidden or occluded
    /// and requests a poll when it becomes visible again.
    pub fn set_visible(&mut self, visible: bool, tx: &mut Tx) {
        if self.window_visible != visible {
            self.window_visible = visible;
            self.last_tick = None;
            tx.request_poll();
        }
    }

    pub fn coordinator_session(&self) -> Option<&CoordinatorSession> {
        self.coordinator_session.as_ref()
    }

    /// The host accepted a message on `page`: read that page's run state now and then every
    /// second for a bounded window. It never marks the run working by itself.
    pub fn watch_startup(&mut self, page: Page, now: f64) {
        self.startup = Some(StartupWatch {
            page,
            until: now + STARTUP_WATCH_SECS,
            next_read: now,
        });
    }

    /// The page being watched after a send, if any.
    pub fn startup_page(&self) -> Option<&Page> {
        self.startup.as_ref().map(|watch| &watch.page)
    }

    /// The watched page, when its run state is due a read. Ends the watch once the run is
    /// confirmed working (`working` is that page's verified state) or the window has passed.
    pub fn startup_read_due(&mut self, now: f64, working: bool) -> Option<Page> {
        let watch = self.startup.as_mut()?;
        if now >= watch.until || working {
            self.startup = None;
            return None;
        }
        if now < watch.next_read {
            return None;
        }
        watch.next_read = now + STARTUP_READ_SECS;
        Some(watch.page.clone())
    }

    /// When the next startup read is due, while a watch runs.
    pub fn startup_wake(&self, now: f64) -> Option<Duration> {
        let watch = self.startup.as_ref()?;
        Some(Duration::from_secs_f64((watch.next_read.min(watch.until) - now).max(0.05)))
    }

    /// Whether activity motion is currently allowed (visible window + motion enabled + not reduced).
    pub fn motion_allowed(&self, motion_preference: bool) -> bool {
        motion_preference && !self.system_reduced_motion.get() && self.window_visible
    }

    /// Whether the spinner is currently animating frame-by-frame.
    pub fn is_animating(&self) -> bool {
        self.animating
    }

    pub fn spinner_pixels(&self) -> &Pixels {
        &self.pixels
    }

    /// Polls coordinator status and advances the tapered-sweep spinner when
    /// at least one working indicator is visible and motion is permitted.
    ///
    /// Returns whether the coordinator state changed and when the spinner needs another tick.
    /// Fixed-size Pixels publish paint updates without invalidating the view tree.
    pub fn poll(
        &mut self,
        now: f64,
        any_working_visible: bool,
        motion_preference: bool,
        colors: &ThemeColors,
    ) -> (bool, Option<Duration>) {
        let mut changed = false;
        if let Some(result) = self.coordinator_job.take() {
            let status = result.unwrap_or_default();
            let session = status.session;
            let hint = status.prompt_suggestion.filter(|_| status.backend.as_deref() != Some("paused"));
            if self.prompt_suggestion != hint {
                self.prompt_suggestion = hint;
                changed = true;
            }
            if self.coordinator_session != session {
                self.coordinator_session = session;
                changed = true;
            }
        }

        let animate = any_working_visible && self.motion_allowed(motion_preference);
        if animate {
            if let Some(last) = self.last_tick {
                let dt = (now - last).clamp(0.0, 0.1) as f32;
                if dt > 0.0 {
                    self.orbit_phase = (self.orbit_phase + dt / ORBIT_PERIOD_SECS).rem_euclid(1.0);
                    self.spinner_phase =
                        (self.spinner_phase + dt / SPINNER_PERIOD_SECS).rem_euclid(1.0);
                }
            }
            self.last_tick = Some(now);
            self.animating = true;
            self.repaint_if_needed(colors, self.spinner_phase, true);
            (changed, Some(if self.orbit_visible.get() { ORBIT_FRAME } else { FRAME_INTERVAL }))
        } else {
            self.last_tick = None;
            self.animating = false;
            self.orbit_phase = STATIC_PHASE;
            self.spinner_phase = STATIC_PHASE;
            self.repaint_if_needed(colors, STATIC_PHASE, false);
            (changed, None)
        }
    }

    fn repaint_if_needed(&mut self, colors: &ThemeColors, phase: f32, moving: bool) {
        let key = PaintKey::new(colors, phase, moving);
        if self.last_paint == Some(key) {
            return;
        }
        let len = (GLYPH_PX * GLYPH_PX * 4) as usize;
        let mut buf = if self.scratch.len() == len {
            std::mem::take(&mut self.scratch)
        } else {
            vec![0u8; len]
        };
        paint_tapered_sweep(colors, phase, moving, &mut buf);
        let mut buf = self.pixels.replace(GLYPH_PX, GLYPH_PX, buf);
        buf.resize(len, 0);
        paint_orbit(colors, self.orbit_phase, &mut buf);
        self.scratch = self.orbit.replace(GLYPH_PX, GLYPH_PX, buf);
        self.last_paint = Some(key);
    }

    #[cfg(test)]
    pub(crate) fn set_coordinator_session_for_test(&mut self, session: Option<CoordinatorSession>) {
        self.coordinator_session = session;
    }

    #[cfg(test)]
    pub(crate) fn set_window_visible_for_test(&mut self, visible: bool) {
        self.window_visible = visible;
        self.last_tick = None;
    }

    #[cfg(test)]
    pub(crate) fn spinner_phase_for_test(&self) -> f32 {
        self.spinner_phase
    }
}

/// Tilt a globe of dotted latitude lines. Leave the gaps transparent and
/// keep the far side faintly visible between the nearer, heavier dots.
fn paint_orbit(c: &ThemeColors, phase: f32, out: &mut [u8]) {
    out.fill(0);
    let n = GLYPH_PX as usize;
    let mid = (n - 1) as f32 * 0.5;
    let tint = if c.dark { c.working.mix(Color::WHITE, 0.36) } else { c.working };
    let rgb = [tint.r, tint.g, tint.b].map(|v| (v * 255.).round() as u8);
    // A gently precessing axis keeps the poles moving. All motions share
    // the rotation period so velocity stays continuous across the loop.
    let turn = phase * TAU;
    let (pitch, yaw) = turn.sin_cos();
    let (tilt_sin, tilt_cos) = (0.31 + 0.28 * pitch).sin_cos();
    let (roll_sin, roll_cos) = (0.49 + 0.24 * yaw).sin_cos();
    for (row, count) in [1, 5, 9, 11, 9, 5, 1].into_iter().enumerate() {
        let (lat, ring) = ((row as f32 - 3.) * PI / 6.).sin_cos();
        for i in 0..count {
            let angle = turn + TAU * (i as f32 + 0.5 * (row % 2) as f32) / count as f32;
            let (sin, cos) = angle.sin_cos();
            let x = ring * sin;
            let y = tilt_cos * lat - tilt_sin * ring * cos;
            let z = tilt_sin * lat + tilt_cos * ring * cos;
            let scale = 19.4 / (1. - 0.18 * z);
            let cx = mid + scale * (roll_cos * x - roll_sin * y);
            let cy = mid + scale * (roll_sin * x + roll_cos * y);
            let depth = 0.5 + 0.5 * z;
            let front = depth * depth * (3. - 2. * depth);
            let radius = 1.24 + 1.25 * front;
            let opacity = 0.19 + 0.81 * front * front;
            for py in (cy - radius - 1.) as usize..=((cy + radius + 1.) as usize).min(n - 1) {
                for px in (cx - radius - 1.) as usize..=((cx + radius + 1.) as usize).min(n - 1) {
                    let dx = px as f32 - cx;
                    let dy = py as f32 - cy;
                    let coverage = ((radius + 0.55 - (dx * dx + dy * dy).sqrt()) / 1.1).clamp(0., 1.);
                    let alpha = (255. * coverage * opacity).round() as u8;
                    let index = (py * n + px) * 4;
                    if alpha > out[index + 3] {
                        out[index..index + 3].copy_from_slice(&rgb);
                        out[index + 3] = alpha;
                    }
                }
            }
        }
    }
}

pub fn composer_glyph(activity: &ActivityState) -> El {
    activity.orbit_visible.set(true);
    el().size(20., 20.).pixels_fit(&activity.orbit, SurfaceFit::Fit).a11y_hidden()
}

/// Paints a compact, lightweight tapered-sweep activity glyph on a fine inset circular track.
///
/// Deliberately NOT a mini orb or marble: a clean, hairline recessed track with a restrained
/// tapered arc that narrows from a crisp rounded leading tip to a soft fading tail.
pub(crate) fn paint_tapered_sweep(
    c: &ThemeColors,
    phase: f32,
    moving: bool,
    out: &mut [u8],
) {
    let n = GLYPH_PX as usize;
    let nf = GLYPH_PX as f32;
    let center = (nf - 1.0) * 0.5;
    let radius = nf * 0.365;
    let track_hw = nf * 0.052;
    let aa = 1.05;

    // Leading angle (clockwise rotation in screen coordinates where +y is down).
    let head = (phase.rem_euclid(1.0) * TAU) - PI * 0.5;
    let arc_span = if moving { 2.36 } else { 1.92 }; // ~135° moving, ~110° static reduced-motion.

    // Fine inset track palette derived from current theme.
    let (track_rgb, track_alpha, rim_rgb, rim_alpha) = if c.dark {
        (
            [c.muted.r, c.muted.g, c.muted.b],
            0.22_f32,
            [1.0_f32, 1.0, 1.0],
            0.09_f32,
        )
    } else {
        (
            [c.muted.r * 0.72, c.muted.g * 0.72, c.muted.b * 0.72],
            0.24_f32,
            [0.0_f32, 0.0, 0.0],
            0.07_f32,
        )
    };

    // Sweep base color from theme `working`, with a subtle restrained lift right at the tip.
    let tip_color = if c.dark {
        c.working.mix(Color::WHITE, 0.22)
    } else {
        c.working.mix(Color::BLACK, 0.08)
    };
    let sweep_base = c.working;

    for y in 0..n {
        let dy = y as f32 - center;
        for x in 0..n {
            let dx = x as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let ring_dist = (dist - radius).abs();

            // 1. Fine inset circular track.
            let track_cov = smoothstep(track_hw + aa, track_hw - aa, ring_dist);
            let mut pr = 0.0_f32;
            let mut pg = 0.0_f32;
            let mut pb = 0.0_f32;
            let mut pa = 0.0_f32;

            if track_cov > 0.0 {
                let a = track_alpha * track_cov;
                // Subtle vertical inset shading: light mode deepens top edge; dark mode lifts bottom edge.
                let vert = if dist > 1e-3 { dy / dist } else { 0.0 };
                let rim = if c.dark {
                    (vert * 0.5 + 0.5) * rim_alpha * track_cov
                } else {
                    (-vert * 0.5 + 0.5) * rim_alpha * track_cov
                };
                blend_over(&mut pr, &mut pg, &mut pb, &mut pa, [track_rgb[0], track_rgb[1], track_rgb[2], a]);
                blend_over(&mut pr, &mut pg, &mut pb, &mut pa, [rim_rgb[0], rim_rgb[1], rim_rgb[2], rim]);
            }

            // 2. Restrained tapered sweep arc with fading tail.
            let angle = dy.atan2(dx);
            let behind = (head - angle).rem_euclid(TAU);
            let mut sweep_cov = 0.0_f32;
            let mut sweep_t = 0.0_f32; // 0.0 at tail end, 1.0 at leading tip.

            if behind <= arc_span {
                let t = 1.0 - behind / arc_span;
                // Taper stroke thickness smoothly from thin tail to crisp leading tip.
                let hw = track_hw * (0.32 + 0.86 * t.powf(0.75));
                let cov = smoothstep(hw + aa, hw - aa, ring_dist);
                if cov > 0.0 {
                    // Smooth alpha fade along the tail.
                    let fade = t.powf(1.55);
                    sweep_cov = cov * fade;
                    sweep_t = t;
                }
            }

            // Crisp rounded leading tip cap (same thickness as tip, NOT an enlarged orb/marble).
            let tip_x = center + radius * head.cos();
            let tip_y = center + radius * head.sin();
            let tip_dist = ((x as f32 - tip_x).powi(2) + (y as f32 - tip_y).powi(2)).sqrt();
            let tip_hw = track_hw * 1.18;
            let tip_cov = smoothstep(tip_hw + aa, tip_hw - aa, tip_dist);
            if tip_cov > sweep_cov {
                sweep_cov = tip_cov;
                sweep_t = 1.0;
            }

            if sweep_cov > 0.0 {
                let highlight = smoothstep(0.72, 1.0, sweep_t);
                let col = sweep_base.mix(tip_color, highlight);
                let alpha = sweep_cov * (if c.dark { 0.96 } else { 0.94 });
                blend_over(&mut pr, &mut pg, &mut pb, &mut pa, [col.r, col.g, col.b, alpha]);
            }

            let idx = (y * n + x) * 4;
            if pa > 1e-5 {
                out[idx] = ((pr / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 1] = ((pg / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 2] = ((pb / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 3] = (pa.clamp(0.0, 1.0) * 255.0).round() as u8;
            } else {
                out[idx] = 0;
                out[idx + 1] = 0;
                out[idx + 2] = 0;
                out[idx + 3] = 0;
            }
        }
    }
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    if (edge1 - edge0).abs() < 1e-6 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn blend_over(dr: &mut f32, dg: &mut f32, db: &mut f32, da: &mut f32, [sr, sg, sb, sa]: [f32; 4]) {
    let inv = 1.0 - sa;
    *dr = sr * sa + *dr * inv;
    *dg = sg * sa + *dg * inv;
    *db = sb * sa + *db * inv;
    *da = sa + *da * inv;
}

/// Renders an anti-aliased determinate progress ring (`Some(0..=100)`) or an animated
/// action-colored loading spinner (`None`) inside a fixed square slot for the compact sidebar
/// update button.
pub fn update_ring_glyph(
    activity: &ActivityState,
    c: &ThemeColors,
    progress: Option<u8>,
    size: f32,
) -> El {
    let q = |color: Color| {
        [
            (color.r.clamp(0.0, 1.0) * 255.0).round() as u8,
            (color.g.clamp(0.0, 1.0) * 255.0).round() as u8,
            (color.b.clamp(0.0, 1.0) * 255.0).round() as u8,
            (color.a.clamp(0.0, 1.0) * 255.0).round() as u8,
        ]
    };
    let phase = if progress.is_some() {
        0.0
    } else if activity.animating {
        activity.spinner_phase
    } else {
        STATIC_PHASE
    };
    let key = UpdateRingKey {
        dark: c.dark,
        color: q(c.action),
        progress: progress.map(|p| p.min(100)),
        phase_quant: ((phase.rem_euclid(1.0) * 360.0).round() as u16) % 360,
        moving: progress.is_none() && activity.animating,
    };
    let pixels = {
        let mut cache = activity.update_ring.borrow_mut();
        let reuse = cache.as_ref().is_some_and(|(k, _)| *k == key);
        if !reuse {
            let mut buf = vec![0u8; (GLYPH_PX * GLYPH_PX * 4) as usize];
            paint_update_ring(c, progress, phase, key.moving, &mut buf);
            *cache = Some((key, Pixels::from_rgba(GLYPH_PX, GLYPH_PX, buf)));
        }
        cache.as_ref().unwrap().1.clone()
    };
    el().size(size, size).pixels_fit(&pixels, SurfaceFit::Fit)
}

fn paint_update_ring(c: &ThemeColors, progress: Option<u8>, phase: f32, moving: bool, out: &mut [u8]) {
    let n = GLYPH_PX as usize;
    let center = (GLYPH_PX as f32 - 1.0) * 0.5;
    let radius = GLYPH_PX as f32 * 0.36;
    let track_hw = GLYPH_PX as f32 * 0.068;
    let aa = 1.15;

    let accent = c.action;
    let tip_color = if c.dark {
        accent.mix(Color { r: 1.0, g: 1.0, b: 1.0, a: 1.0 }, 0.32)
    } else {
        accent.mix(c.action_top, 0.35)
    };
    let track_alpha = if c.dark { 0.24 } else { 0.20 };

    // Determinate: arc from 12 o'clock (-PI/2) clockwise by frac * TAU.
    // Indeterminate: smooth tapered sweep like the working spinner, in action blue.
    let start_angle = -PI * 0.5;
    let sweep_arc = match progress {
        Some(pct) => (pct.clamp(0, 100) as f32 / 100.0) * TAU,
        None => (if moving { 235.0_f32 } else { 200.0_f32 }).to_radians(),
    };
    let head = match progress {
        Some(_) => start_angle + sweep_arc,
        None => phase.rem_euclid(1.0) * TAU - PI * 0.5,
    };

    for y in 0..n {
        let dy = y as f32 - center;
        for x in 0..n {
            let dx = x as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let ring_err = (dist - radius).abs();

            let mut pr = 0.0_f32;
            let mut pg = 0.0_f32;
            let mut pb = 0.0_f32;
            let mut pa = 0.0_f32;

            // Subtle circular track.
            let track_cov = smoothstep(track_hw + aa, track_hw - aa, ring_err);
            if track_cov > 0.0 {
                blend_over(
                    &mut pr,
                    &mut pg,
                    &mut pb,
                    &mut pa,
                    [accent.r, accent.g, accent.b, track_cov * track_alpha],
                );
            }

            // Active progress arc or tapered spinner sweep.
            let mut arc_cov = 0.0_f32;
            let mut arc_t = 1.0_f32;
            if sweep_arc > 0.01 {
                let angle = dy.atan2(dx);
                match progress {
                    Some(pct) => {
                        let cw = (angle - start_angle).rem_euclid(TAU);
                        let hw = track_hw * 1.12;
                        if pct >= 100 || cw <= sweep_arc {
                            arc_cov = smoothstep(hw + aa, hw - aa, ring_err);
                            arc_t = (cw / sweep_arc.max(0.01)).clamp(0.0, 1.0);
                        }
                        if pct < 100 {
                            // Rounded start & end caps for crisp progress ring geometry.
                            for cap_angle in [start_angle, head] {
                                let cx = center + radius * cap_angle.cos();
                                let cy = center + radius * cap_angle.sin();
                                let cdist = ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt();
                                let cap_cov = smoothstep(hw + aa, hw - aa, cdist);
                                if cap_cov > arc_cov {
                                    arc_cov = cap_cov;
                                    arc_t = if cap_angle == head { 1.0 } else { 0.0 };
                                }
                            }
                        }
                    }
                    None => {
                        let behind = (head - angle).rem_euclid(TAU);
                        if behind <= sweep_arc {
                            let t = 1.0 - behind / sweep_arc;
                            let hw = track_hw * (0.48 + 0.72 * t);
                            let cov = smoothstep(hw + aa, hw - aa, ring_err);
                            let fade = smoothstep(0.0, 0.25, t) * (0.18 + 0.82 * t.powf(1.2));
                            arc_cov = cov * fade;
                            arc_t = t;
                        }
                        let tip_x = center + radius * head.cos();
                        let tip_y = center + radius * head.sin();
                        let tip_dist = ((x as f32 - tip_x).powi(2) + (y as f32 - tip_y).powi(2)).sqrt();
                        let tip_hw = track_hw * 1.18;
                        let tip_cov = smoothstep(tip_hw + aa, tip_hw - aa, tip_dist);
                        if tip_cov > arc_cov {
                            arc_cov = tip_cov;
                            arc_t = 1.0;
                        }
                    }
                }
            }

            if arc_cov > 0.0 {
                let highlight = smoothstep(0.7, 1.0, arc_t);
                let col = accent.mix(tip_color, highlight);
                blend_over(
                    &mut pr,
                    &mut pg,
                    &mut pb,
                    &mut pa,
                    [col.r, col.g, col.b, arc_cov * 0.96],
                );
            }

            let idx = (y * n + x) * 4;
            if pa > 1e-5 {
                out[idx] = ((pr / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 1] = ((pg / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 2] = ((pb / pa).clamp(0.0, 1.0) * 255.0).round() as u8;
                out[idx + 3] = (pa.clamp(0.0, 1.0) * 255.0).round() as u8;
            } else {
                out[idx] = 0;
                out[idx + 1] = 0;
                out[idx + 2] = 0;
                out[idx + 3] = 0;
            }
        }
    }
}

/// Renders the bespoke tapered-sweep working glyph inside a fixed square slot.
pub fn working_glyph(activity: &ActivityState, size: f32, slot: f32, tooltip: &str) -> El {
    el().size(slot, slot)
        .center()
        .help(tooltip.to_owned())
        .child(
            el().size(size, size)
                .pixels_fit(activity.spinner_pixels(), SurfaceFit::Fit),
        )
}

/// Renders any status icon inside a fixed `slot × slot` box so rows stay aligned and never
/// shift layout when transitioning between Working, Paused, Queued, Stopped, and Idle.
pub fn status_slot(
    activity: &ActivityState,
    status: &str,
    size: f32,
    slot: f32,
    c: &ThemeColors,
) -> El {
    if status == "Working" {
        return working_glyph(activity, size, slot, status);
    }
    let shape = match status {
        "Paused" => &icons::STATUS_PAUSED,
        "Needs your response" | "Approval needed" | "Waiting" => &icons::STATUS_WAITING,
        "Queued" | "Starting" => &icons::STATUS_QUEUED,
        "Finished" => &icons::STATUS_DONE,
        "Stopped" => &icons::STATUS_STOPPED,
        "Failed" => &icons::STATUS_FAILED,
        _ => &icons::STATUS_IDLE,
    };
    el().size(slot, slot)
        .center()
        .help(status.to_owned())
        .child(icon(shape, size).color(c.status(status)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Connection;
    use serde_json::json;

    fn dummy_decisions() -> DecisionState {
        let host = Host::new(
            Connection {
                endpoint: "http://127.0.0.1:1".into(),
                instance_id: String::new(),
                access_token: String::new(),
            },
            None,
        )
        .unwrap();
        DecisionState::new(host, false)
    }

    #[test]
    fn pending_paused_and_stopped_never_classify_as_working() {
        let decisions = dummy_decisions();
        for (status, paused, expected) in [
            ("running", false, true),
            ("in_progress", false, true),
            ("running", true, false),
            ("paused", false, false),
            ("pending", false, false),
            ("queued", false, false),
            ("preparing", false, false),
            ("starting", false, false),
            ("waiting", false, false),
            ("stopped", false, false),
            ("interrupted", false, false),
            ("cancelled", false, false),
            ("completed", false, false),
            ("succeeded", false, false),
            ("failed", false, false),
        ] {
            let run: Run = serde_json::from_value(json!({
                "status": status,
                "paused": paused,
            }))
            .unwrap();
            assert_eq!(
                run_is_working("t1", &run, &decisions),
                expected,
                "status={status} paused={paused}"
            );
        }

        // Coordinator session states follow the same strict rule.
        for (state, expected) in [
            ("running", true),
            ("in_progress", true),
            ("pending", false),
            ("queued", false),
            ("paused", false),
            ("waiting", false),
            ("stopped", false),
            ("idle", false),
        ] {
            let session = CoordinatorSession {
                state: state.into(),
                ..Default::default()
            };
            assert_eq!(
                coordinator_is_working(Some(&session), &decisions),
                expected,
                "coordinator state={state}"
            );
        }
    }

    #[test]
    fn activity_does_not_confuse_a_queued_native_run_with_a_running_session() {
        let session = CoordinatorSession {
            state: "running".into(),
            executing: Some(false),
            active_run_id: Some("queued-run".into()),
            ..Default::default()
        };
        assert!(!coordinator_is_working(Some(&session), &dummy_decisions()));
    }

    #[test]
    fn only_blocking_live_coordinator_requests_mask_a_running_coordinator() {
        use crate::host::{Catalog, CoordinatorPendingRequest, DecisionsSnapshot};
        let session = CoordinatorSession {
            id: "sess-1".into(),
            state: "running".into(),
            environment_id: Some("env-local".into()),
            thread_id: Some("coord-thr-1".into()),
            active_run_id: Some("run-1".into()),
            ..Default::default()
        };
        for (blocking, working) in [(Some(false), true), (Some(true), false), (None, false)] {
            let mut decisions = dummy_decisions();
            decisions.apply_snapshot(
                DecisionsSnapshot {
                    pending_inputs: Ok(vec![]),
                    coordinator: Ok(CoordinatorStatus {
                        prompt_suggestion: None,
                        backend: Some("tot-t3".into()),
                        session: Some(session.clone()),
                        pending: vec![CoordinatorPendingRequest {
                            key: "perm-1".into(),
                            kind: "permission".into(),
                            status: "pending".into(),
                            live: true,
                            blocking,
                            schema_hash: None,
                            session_id: Some("sess-1".into()),
                            summary: Some("Run the tests".into()),
                            questions: vec![],
                        }],
                    }),
                },
                &Catalog::default(),
            );
            assert!(decisions.items.iter().any(|card| card.availability.is_live_pending()));
            assert_eq!(
                coordinator_is_working(Some(&session), &decisions),
                working,
                "blocking={blocking:?}"
            );
        }
    }

    #[test]
    fn startup_reads_start_at_once_end_when_working_is_confirmed_and_stay_bounded() {
        let mut activity = ActivityState::new();
        assert!(activity.startup_read_due(0., false).is_none());
        assert!(activity.startup_wake(0.).is_none());

        // A host receipt reads the page at once, then briskly until the run starts.
        activity.watch_startup(Page::Main, 10.);
        assert_eq!(activity.startup_read_due(10., false), Some(Page::Main));
        assert_eq!(activity.startup_read_due(10.2, false), None);
        assert!(activity.startup_wake(10.2).unwrap() <= Duration::from_millis(300));
        assert_eq!(activity.startup_read_due(10.5, false), Some(Page::Main));

        // Once that page's run is confirmed working, quick reads stop.
        assert_eq!(activity.startup_read_due(10.8, true), None);
        assert!(activity.startup_page().is_none() && activity.startup_wake(10.8).is_none());

        // A run that never starts ends the watch after its window: no permanent fast reads.
        let worker = Page::Worker { project: "p".into(), thread: "t".into() };
        activity.watch_startup(worker.clone(), 20.);
        let mut reads = 0;
        let mut now = 20.;
        while now < 60. {
            if let Some(page) = activity.startup_read_due(now, false) {
                assert_eq!(page, worker);
                reads += 1;
            }
            now += 0.25;
        }
        assert!((20..=30).contains(&reads), "reads={reads}");
        assert!(activity.startup_page().is_none() && activity.startup_wake(now).is_none());
    }

    #[test]
    fn channel_sidebar_status_shows_working_only_for_actually_running_agents() {
        let decisions = dummy_decisions();
        let make = |v: serde_json::Value| serde_json::from_value::<Channel>(v).unwrap();

        let running_worker = make(json!({
            "id": "p1", "name": "Alpha", "working": false, "queued": false,
            "workers": [{"threadId": "w1", "title": "Task", "status": "running"}]
        }));
        assert_eq!(channel_sidebar_status(&running_worker, &decisions), Some("Working"));

        let queued_only = make(json!({
            "id": "p2", "name": "Beta", "working": false, "queued": true,
            "workers": [{"threadId": "w2", "title": "Task", "status": "pending"}]
        }));
        assert_eq!(channel_sidebar_status(&queued_only, &decisions), Some("Queued"));

        let mut starting = make(json!({"id": "starting", "name": "Starting bot", "starting": true}));
        assert_eq!(channel_sidebar_status(&starting, &decisions), Some("Starting"));
        starting.queued = true;
        assert_eq!(channel_sidebar_status(&starting, &decisions), Some("Queued"));

        let paused_only = make(json!({
            "id": "p3", "name": "Gamma", "working": false, "queued": false,
            "workers": [{"threadId": "w3", "title": "Task", "status": "running", "paused": true}]
        }));
        assert_eq!(channel_sidebar_status(&paused_only, &decisions), Some("Paused"));

        let stopped_only = make(json!({
            "id": "p4", "name": "Delta", "working": false, "queued": false,
            "workers": [{"threadId": "w4", "title": "Task", "status": "stopped"}]
        }));
        assert_eq!(channel_sidebar_status(&stopped_only, &decisions), None);
    }

    #[test]
    fn motion_setting_reduced_motion_and_hidden_window_halt_wakes() {
        let colors = ThemeColors::new(true);
        let mut activity = ActivityState::new();

        // Active + motion enabled + visible -> animates and schedules wake.
        let (_, wake) = activity.poll(1.0, true, true, &colors);
        assert!(wake.is_some());
        assert!(activity.is_animating());
        assert_eq!(wake, Some(FRAME_INTERVAL));
        let _ = composer_glyph(&activity);
        let p1 = activity.spinner_phase_for_test();
        let (changed, wake2) = activity.poll(1.05, true, true, &colors);
        assert!(!changed && wake2.is_some(), "a spinner tick must not rebuild the view");
        assert_ne!(activity.spinner_phase_for_test(), p1);
        assert_eq!(wake2, Some(ORBIT_FRAME));
        assert!((activity.orbit_phase - p1 - 0.05 / ORBIT_PERIOD_SECS).abs() < 1e-6);

        // Motion preference disabled -> snaps static, no wake.
        let (_, wake_off) = activity.poll(1.10, true, false, &colors);
        assert!(wake_off.is_none());
        assert!(!activity.is_animating());
        assert_eq!(activity.spinner_phase_for_test(), STATIC_PHASE);

        // System reduced motion -> snaps static, no wake.
        activity.begin_view(true);
        let (_, wake_rm) = activity.poll(1.15, true, true, &colors);
        assert!(wake_rm.is_none());
        assert!(!activity.is_animating());
        activity.begin_view(false);

        // Hidden window -> snaps static, no wake; visible resumes cleanly.
        activity.set_window_visible_for_test(false);
        let (_, wake_hidden) = activity.poll(1.20, true, true, &colors);
        assert!(wake_hidden.is_none());
        assert!(!activity.is_animating());

        activity.set_window_visible_for_test(true);
        let (_, wake_resumed) = activity.poll(1.25, true, true, &colors);
        assert!(wake_resumed.is_some());
        assert!(activity.is_animating());

        // No working agent visible -> stops animating and schedules no wake.
        let (_, wake_idle) = activity.poll(1.30, false, true, &colors);
        assert!(wake_idle.is_none());
        assert!(!activity.is_animating());
    }

    #[test]
    fn composer_orbit_moves_and_stays_inside_the_slot() {
        let mut buf = vec![0; (GLYPH_PX * GLYPH_PX * 4) as usize];
        for dark in [false, true] {
            let colors = ThemeColors::new(dark);
            paint_orbit(&colors, 0., &mut buf);
            let before = buf.clone();
            paint_orbit(&colors, 0.25, &mut buf);
            assert_ne!(before, buf);
            // Clear space between dots, with distinct near and far weights.
            let alpha = || buf.chunks_exact(4).map(|p| p[3]);
            assert!(alpha().filter(|&a| a == 0).count() > buf.len() / 6);
            assert!(alpha().filter(|&a| a > 190).count() > 40);
            assert!(alpha().filter(|&a| (45..100).contains(&a)).count() > 30);
            assert!(buf.chunks_exact(4).enumerate().all(|(i, p)| {
                let n = GLYPH_PX as usize;
                p[3] == 0 || ((1..n-1).contains(&(i % n)) && (1..n-1).contains(&(i / n)))
            }));
        }
    }

    #[test]
    fn tapered_sweep_renders_visible_pixels_in_light_and_dark_themes() {
        for dark in [false, true] {
            let colors = ThemeColors::new(dark);
            let mut buf_a = vec![0u8; (GLYPH_PX * GLYPH_PX * 4) as usize];
            let mut buf_b = vec![0u8; (GLYPH_PX * GLYPH_PX * 4) as usize];
            paint_tapered_sweep(&colors, 0.0, true, &mut buf_a);
            paint_tapered_sweep(&colors, 0.25, true, &mut buf_b);
            let non_transparent = buf_a.chunks_exact(4).filter(|px| px[3] > 20).count();
            assert!(non_transparent > 150, "dark={dark}: too few visible pixels ({non_transparent})");
            assert_ne!(buf_a, buf_b, "dark={dark}: advancing phase must move the sweep");
        }
    }
}
