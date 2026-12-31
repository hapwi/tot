//! Lightweight activity indicators, truthful running-state classification, and
//! motion/visibility-aware animation for Rune.
//!
//! The composer and compact indicators each share a live dotted animation surface.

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
const ORBIT_PERIOD_SECS: f32 = 2.7;
const ORBIT_FRAME: Duration = Duration::from_millis(16);
const FRAME_INTERVAL: Duration = Duration::from_millis(33);
const STATIC_PHASE: f32 = 0.875;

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
        Page::ProjectThread { project, thread } => catalog.project_bots.iter().find(|bot| &bot.id == project)
            .and_then(|bot| bot.threads.iter().find(|t| &t.thread_id == thread))
            .is_some_and(|t| t.executing == Some(true) && decisions.live_attention_for_thread(thread).is_none()),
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

pub(crate) struct ComposerActivity<'a> {
    pub startup: Option<&'a str>,
    pub reply: Option<crate::host::SendPhase>,
    pub workers: Option<usize>,
}

impl ComposerActivity<'_> {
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

pub(crate) fn composer_activity(s: &crate::State) -> ComposerActivity<'_> {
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
        Page::ProjectThread { thread, .. } => Some(thread.as_str()),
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
    // Use this conversation's receipt immediately, before the catalog catches up.
    let phase = if matches!(page, Page::Project(_) | Page::ProjectThread { .. } | Page::Persona { .. }) {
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
    let startup_thread = match page {
        Page::Main if !coordinator_needs_attention(decisions) =>
            s.activity.coordinator_session().and_then(|session| session.thread_id.as_deref()),
        _ => thread.filter(|id| decisions.live_attention_for_thread(id).is_none()),
    };
    let startup = startup_thread
        .filter(|_| catalog_current && catalog.activity_workers_current != Some(false))
        .and_then(|id| catalog.provider_startup.get(id)).map(String::as_str);
    let reply = match phase {
        phase @ Some(SendPhase::Queued | SendPhase::Unconfirmed) => phase,
        _ if startup.is_some() => Some(SendPhase::Starting),
        _ if working || phase == Some(SendPhase::Working) => Some(SendPhase::Working),
        Some(SendPhase::Starting) => Some(SendPhase::Starting),
        Some(SendPhase::Sending | SendPhase::Received) if s.main_send_optimistically_working() =>
            Some(SendPhase::Working),
        _ => None,
    };
    ComposerActivity { reply, workers, startup }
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
    progress: u8,
}

/// Owns animation phase, reduced-motion / hidden-window gating, coordinator running state,
/// and the rasterized dotted glyph buffer.
pub struct ActivityState {
    pixels: Pixels,
    orbit: Pixels,
    scratch: Vec<u8>,
    last_paint: Option<PaintKey>,
    update_ring: RefCell<Option<(UpdateRingKey, Pixels)>>,
    spinner_phase: f32,
    compact_visible: Cell<bool>,
    compact_was_visible: bool,
    compact_pattern: DotPattern,
    orbit_visible: Cell<bool>,
    was_visible: bool,
    pattern: DotPattern,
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
        let compact_pattern = DotPattern::choose(None);
        paint_orbit(&defaults, compact_pattern, STATIC_PHASE, &mut buf);
        let pixels = Pixels::from_rgba(GLYPH_PX, GLYPH_PX, buf);
        let mut orbit = vec![0; len];
        let pattern = DotPattern::choose(None);
        paint_orbit(&defaults, pattern, STATIC_PHASE, &mut orbit);
        Self {
            pixels,
            orbit: Pixels::from_rgba(GLYPH_PX, GLYPH_PX, orbit),
            scratch: Vec::new(),
            last_paint: Some(PaintKey::new(&defaults, STATIC_PHASE, false)),
            update_ring: RefCell::new(None),
            spinner_phase: STATIC_PHASE,
            compact_visible: Cell::new(false),
            compact_was_visible: false,
            compact_pattern,
            orbit_visible: Cell::new(false),
            was_visible: false,
            pattern,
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
        self.compact_visible.set(false);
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
        self.compact_visible.set(true);
        &self.pixels
    }

    /// Polls coordinator status and advances the dotted spinner when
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

        // Prepare the next design while the composer indicator is offscreen.
        // Background workers can keep other indicators moving between replies.
        let visible = self.orbit_visible.get();
        if self.was_visible && !visible {
            self.pattern = DotPattern::choose(Some(self.pattern));
            self.last_paint = None;
        }
        self.was_visible = visible;
        let compact = self.compact_visible.get();
        if self.compact_was_visible && !compact {
            self.compact_pattern = DotPattern::choose(Some(self.compact_pattern));
            self.last_paint = None;
        }
        self.compact_was_visible = compact;
        let animate = (any_working_visible || compact || visible) && self.motion_allowed(motion_preference);
        if animate {
            if let Some(last) = self.last_tick {
                let dt = (now - last).clamp(0.0, 0.1) as f32;
                if dt > 0.0 {
                    self.spinner_phase = (self.spinner_phase + dt / ORBIT_PERIOD_SECS).rem_euclid(1.0);
                }
            }
            self.last_tick = Some(now);
            self.animating = true;
            self.repaint_if_needed(colors, self.spinner_phase, true);
            (changed, Some(if self.orbit_visible.get() { ORBIT_FRAME } else { FRAME_INTERVAL }))
        } else {
            self.last_tick = None;
            self.animating = false;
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
        paint_orbit(colors, self.compact_pattern, phase, &mut buf);
        let mut buf = self.pixels.replace(GLYPH_PX, GLYPH_PX, buf);
        buf.resize(len, 0);
        paint_orbit(colors, self.pattern, phase, &mut buf);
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DotPattern {
    Ripple,
    Silk,
    Spark,
    Bloom,
    Cascade,
    Comet,
    Infinity,
    Tumble,
    Bounce,
}

impl DotPattern {
    const ALL: [Self; 9] = [
        Self::Ripple, Self::Silk, Self::Spark, Self::Bloom, Self::Cascade,
        Self::Comet, Self::Infinity, Self::Tumble, Self::Bounce,
    ];

    fn choose(previous: Option<Self>) -> Self {
        // Give Ripple a second ticket and skip the previous design.
        let mut choices = Self::ALL.into_iter().chain([Self::Ripple]).filter(|p| Some(*p) != previous);
        let index = uuid::Uuid::new_v4().as_u128() as usize % choices.clone().count();
        choices.nth(index).unwrap()
    }
}

fn paint_orbit(c: &ThemeColors, pattern: DotPattern, phase: f32, out: &mut [u8]) {
    out.fill(0);
    let n = GLYPH_PX as usize;
    let mid = (n - 1) as f32 * 0.5;
    let tint = if c.dark { c.working.mix(Color::WHITE, 0.36) } else { c.working };
    let rgb = [tint.r, tint.g, tint.b].map(|v| (v * 255.).round() as u8);
    // Draw in composer points, then antialias at the backing resolution.
    let mut dot = |x: f32, y: f32, size: f32, opacity: f32| {
        let scale = GLYPH_PX as f32 / 20.;
        let (cx, cy, radius) = (mid + x * scale, mid + y * scale, size * scale);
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
    };
    let turn = phase * TAU;
    match pattern {
        DotPattern::Ripple => {
            for x in -2..=2 {
                for y in -2..=2 {
                    let d = ((x*x + y*y) as f32).sqrt();
                    if d > 2.3 { continue; }
                    let pulse = (0.5 + 0.5 * (2. * turn - 1.96 * d).cos()).powi(2);
                    dot(x as f32 * 3.45, y as f32 * 3.45, 0.60 + 0.68 * pulse, 0.36 + 0.64 * pulse);
                }
            }
        }
        DotPattern::Silk => {
            // Counterposed strands wind up and relax as the helix rocks.
            let (sin, cos) = (0.32 * turn.sin()).sin_cos();
            for i in 0..10 {
                let u = i as f32 / 9. - 0.5;
                let angle = u * (TAU + 1.35 * turn.cos()) - 2. * turn;
                let (wave, depth) = angle.sin_cos();
                for side in [-1., 1.] {
                    let front = 0.5 + 0.5 * side * depth;
                    let x = 14.6 * u;
                    let y = side * wave * (5.2 - 7. * u * u);
                    dot(x*cos - y*sin, x*sin + y*cos, 0.63 + 0.55 * front, 0.31 + 0.69 * front);
                }
            }
        }
        DotPattern::Bloom => {
            for petal in 0..6 {
                let angle = petal as f32 * TAU / 6. + turn / 3.;
                for i in 0..3 {
                    let wave = (2. * turn + i as f32 * 0.8).sin();
                    let radius = 2.6 + i as f32 * 2.45 + 0.65 * wave;
                    let (y, x) = (angle + i as f32 * 0.26 * turn.cos()).sin_cos();
                    dot(x * radius, y * radius, 0.89 + 0.19 * wave, 0.80 + 0.20 * wave);
                }
            }
        }
        DotPattern::Cascade => {
            for column in -2..=2 {
                let wave = (2. * turn - column as f32 * 0.94).sin();
                for row in -1..=1 {
                    let y = 3.45 * row as f32 + wave * 3.35;
                    let power = 1. - y.abs() / 8.;
                    dot(column as f32 * 3.5, y, 0.75 + 0.5 * power, 0.29 + 0.71 * power);
                }
            }
        }
        DotPattern::Comet => {
            for i in 0..9 {
                let t = i as f32 / 8.;
                let angle = turn - 1.96 * t;
                let (y, x) = angle.sin_cos();
                let radius = 6.6 + 0.92 * (2. * angle).sin();
                for side in [-1., 1.] {
                    dot(side * x * radius, side * y * radius, 1.42 - 0.89 * t, 1. - 0.83 * t);
                }
            }
        }
        DotPattern::Infinity => {
            // A bright crest travels through the crossing of a figure eight.
            for i in 0..18 {
                let angle = TAU * i as f32 / 18. + turn;
                let crest = (0.5 + 0.5 * (angle - 2. * turn).cos()).powi(3);
                dot(7.4 * angle.sin(), 4.3 * (2. * angle).sin(), 0.75 + 0.62 * crest, 0.38 + 0.62 * crest);
            }
        }
        DotPattern::Tumble => {
            // Project the corners and edge midpoints of a rolling cube.
            let (sin, cos) = turn.sin_cos();
            let (pitch, tilt) = (0.52 + 0.34 * turn.sin()).sin_cos();
            for x in -1..=1 {
                for y in -1..=1 {
                    for z in -1..=1 {
                        if x*x + y*y + z*z < 2 { continue; }
                        let u = x as f32 * cos - z as f32 * sin;
                        let v = x as f32 * sin + z as f32 * cos;
                        let depth = 0.5 + 0.28 * (v * tilt + y as f32 * pitch);
                        dot(4.75 * u, 4.75 * (y as f32 * tilt - v * pitch),
                            0.65 + 0.6 * depth, 0.24 + 0.76 * depth);
                    }
                }
            }
        }
        DotPattern::Bounce => {
            for i in -2..=2 {
                let x = i as f32 * 3.5;
                let angle = 2. * turn - i as f32 * 0.95;
                for trail in (0..3).rev() {
                    let t = trail as f32;
                    let lift = (0.5 + 0.5 * (angle - 0.36 * t).cos()).powi(2);
                    dot(x, 4.2 - 10. * lift, 1.36 - 0.32 * t, 1. - 0.37 * t);
                }
                dot(x, 7.1, 0.72, 0.4);
            }
        }
        DotPattern::Spark => {
            for i in 0..8 {
                let angle = i as f32 * TAU / 8. + turn * 0.25;
                let pulse = (0.5 + 0.5 * (3. * angle - 2. * turn).cos()).powi(2);
                let (y, x) = angle.sin_cos();
                let inner = 3.55 + 0.7 * pulse;
                let outer = 6.5 + 1.4 * pulse;
                dot(x * inner, y * inner, 1., 1. - 0.4 * pulse);
                dot(x * outer, y * outer, 0.68 + 0.61 * pulse, 0.38 + 0.62 * pulse);
            }
            dot(0., 0., 1.18, 0.95);
        }
    }
}

pub fn composer_glyph(activity: &ActivityState) -> El {
    activity.orbit_visible.set(true);
    el().size(20., 20.).pixels_fit(&activity.orbit, SurfaceFit::Fit).a11y_hidden()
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

/// Renders the measured download percentage in the sidebar.
pub fn update_ring_glyph(
    activity: &ActivityState,
    c: &ThemeColors,
    progress: u8,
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
    let key = UpdateRingKey {
        dark: c.dark,
        color: q(c.action),
        progress: progress.min(100),
    };
    let pixels = {
        let mut cache = activity.update_ring.borrow_mut();
        let reuse = cache.as_ref().is_some_and(|(k, _)| *k == key);
        if !reuse {
            let mut buf = vec![0u8; (GLYPH_PX * GLYPH_PX * 4) as usize];
            paint_update_ring(c, key.progress, &mut buf);
            *cache = Some((key, Pixels::from_rgba(GLYPH_PX, GLYPH_PX, buf)));
        }
        cache.as_ref().unwrap().1.clone()
    };
    el().size(size, size).pixels_fit(&pixels, SurfaceFit::Fit)
}

fn paint_update_ring(c: &ThemeColors, pct: u8, out: &mut [u8]) {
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
    let start_angle = -PI * 0.5;
    let sweep_arc = (pct as f32 / 100.0) * TAU;
    let head = start_angle + sweep_arc;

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

            // Active progress arc.
            let mut arc_cov = 0.0_f32;
            let mut arc_t = 1.0_f32;
            if sweep_arc > 0.01 {
                let angle = dy.atan2(dx);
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

/// Renders the bespoke dotted working glyph inside a fixed square slot.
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
                        worker_permissions: vec![],
                        prompt_suggestion: None,
                        backend: Some("tot-t3".into()),
                        session: Some(session.clone()),
                        pending: vec![CoordinatorPendingRequest {
                            allowed_decisions: None,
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
        assert!((activity.spinner_phase - p1 - 0.05 / ORBIT_PERIOD_SECS).abs() < 1e-6);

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
        for pattern in DotPattern::ALL {
            assert_ne!(DotPattern::choose(Some(pattern)), pattern);
            for dark in [false, true] {
                let colors = ThemeColors::new(dark);
                paint_orbit(&colors, pattern, 0., &mut buf);
                let before = buf.clone();
                for frame in 1..=164 {
                    paint_orbit(&colors, pattern, frame as f32 / 164., &mut buf);
                    if frame == 41 { assert_ne!(before, buf); }
                    let alpha = || buf.chunks_exact(4).map(|p| p[3]);
                    assert!(alpha().filter(|&a| a == 0).count() > buf.len() / 6, "{pattern:?} frame {frame}");
                    assert!(alpha().any(|a| a > 160), "{pattern:?} frame {frame}");
                    assert!(buf.chunks_exact(4).enumerate().all(|(i, p)| {
                        let n = GLYPH_PX as usize;
                        p[3] == 0 || ((1..n-1).contains(&(i % n)) && (1..n-1).contains(&(i / n)))
                    }), "{pattern:?} frame {frame}");
                }
            }
        }
    }

    #[test]
    fn dot_choices_hold_until_each_indicator_disappears() {
        let mut a = ActivityState::new();
        let colors = ThemeColors::new(true);
        let original = (a.pattern, a.compact_pattern);
        for tick in 0..3 {
            a.begin_view(false);
            let _ = composer_glyph(&a);
            let _ = working_glyph(&a, 11., 12., "Working");
            a.poll(tick as f64, true, true, &colors);
            assert_eq!((a.pattern, a.compact_pattern), original);
        }
        a.begin_view(false);
        let _ = working_glyph(&a, 11., 12., "Working");
        a.poll(3., true, true, &colors);
        assert_ne!(a.pattern, original.0);
        assert_eq!(a.compact_pattern, original.1);
        a.begin_view(false);
        a.poll(4., false, true, &colors);
        assert_ne!(a.compact_pattern, original.1);
    }
}
