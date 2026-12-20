use super::*;
use crate::{Host, worker_history::ForegroundRead};
use serde::Deserialize;

#[derive(Default, PartialEq)]
pub(crate) enum Panel {
    #[default]
    Home,
    Stats,
}

#[derive(Default)]
pub(crate) struct Sidebar {
    pub(crate) panel: Panel,
    pub(crate) lanes_open: bool,
    limit: Option<String>,
    pub(super) projects_open: bool,
    next_limits: f64,
    range: usize,
    window_index: usize,
    history_end: Option<u64>,
    drag_start: (u64, Option<u64>),
    history_height: f32,
    read: ForegroundRead<Result<Usage, String>>,
    data: Option<Usage>,
    failed: bool,
    next: f64,
    tick: u64,
    demo_started: Option<u64>,
}

#[derive(Deserialize)]
pub(crate) struct Usage {
    days: Vec<Day>,
    ranges: [Range; 3],
    streak: usize,
    best: usize,
    active: usize,
    sessions: usize,
    first: Option<String>,
    readable: bool,
    refreshing: bool,
    partial: bool,
}
#[derive(Deserialize)]
struct Day {
    day: String,
    tokens: u64,
}
#[derive(Deserialize)]
struct Range {
    tokens: u64,
    models: Vec<Model>,
    trend: Vec<Period>,
}
#[derive(Deserialize)]
struct Period {
    day: String,
    until: String,
    tokens: u64,
}
#[derive(Deserialize)]
struct Model {
    model: String,
    provider: String,
    tokens: u64,
}

impl Sidebar {
    pub(crate) fn home(&self) -> bool {
        self.panel == Panel::Home
    }
    pub(super) fn open_usage(&mut self, surfaces: &mut desktop_surfaces::DesktopSurfacesState) {
        if self.panel != Panel::Stats {
            self.panel = Panel::Stats;
            surfaces.pending_credit_redeem = None;
        }
    }
    pub(crate) fn poll(
        &mut self,
        host: &Host,
        now: f64,
        wake: Option<rune::Waker>,
        surfaces: &mut desktop_surfaces::DesktopSurfacesState,
    ) -> bool {
        if self.next_limits == 0. || (self.panel == Panel::Stats && now >= self.next_limits) {
            surfaces.load_rail_limits(false);
            self.next_limits = now + 60.;
        }
        let mut changed = self.lanes_open && self.tick != now as u64;
        self.tick = now as u64;
        self.demo_started.get_or_insert(self.tick);
        if let Some(result) = self.read.take(|| Err(String::new())) {
            self.failed = result.is_err();
            if let Ok(data) = result
                && (data.readable || !data.refreshing || self.data.is_none())
            {
                self.data = Some(data);
            }
            self.next = now + if self.data.as_ref().is_some_and(|d| d.refreshing) { 6. } else { 65. };
            changed = true;
        }
        if now >= self.next && !self.read.is_pending() {
            let host = host.clone();
            self.read.request(move || host.sidebar_usage(), wake);
        }
        changed
    }
}

pub(super) fn card(node: El, c: &Colors) -> El {
    node.radius(13.).continuous_corners().fill(c.panel.mix(c.active, 0.32)).border_gradient(
        1.,
        c.edge_top,
        c.edge_soft,
    )
}

fn count(n: u64) -> String {
    for (unit, suffix) in [(1_000_000_000, "B"), (1_000_000, "M"), (1_000, "K")] {
        if n >= unit {
            return format!("{:.2}{suffix}", n as f64 / unit as f64);
        }
    }
    n.to_string()
}

pub(super) fn mint(c: &Colors) -> Color {
    if c.dark { Color { r: 0.32, g: 0.76, b: 0.55, a: 1. } } else { Color { r: 0.05, g: 0.49, b: 0.34, a: 1. } }
}

fn metric(name: &str, value: &str, c: &Colors) -> El {
    col().w(0.).grow(1.).gap(3.).child(label(name, META, c.secondary)).child(label(
        value,
        TextStyle::new(17., 500.).lh(21.),
        c.text,
    ))
}

fn token_chart(range: &Range, c: &Colors, compact: bool) -> El {
    let height = if compact { 34. } else { 52. };
    let peak = range.trend.iter().map(|p| p.tokens).max().unwrap_or(0).max(1) as f32;
    let mut chart = row().w_full().gap(if compact { 2. } else { 3. }).h(height);
    for period in &range.trend {
        let span = if period.day == period.until {
            period.day.clone()
        } else {
            format!("{} – {}", period.day, period.until)
        };
        chart = chart.child(
            col()
                .w(0.)
                .grow(1.)
                .h(height)
                .help(format!("{span} · {} tokens", count(period.tokens)))
                .child(el().grow(1.))
                .child(
                    el().w_full()
                        .h((period.tokens as f32 / peak * height).max(2.))
                        .radius(3.)
                        .fill(if period.tokens == 0 { c.edge } else { mint(c).alpha(0.72) })
                        .hover_fill(mint(c))
                        .frame_motion(RAIL_MOTION),
                ),
        );
    }
    chart
}

pub(super) const TOKEN_HEIGHT: f32 = 72.;

pub(super) fn token_summary(s: &State, c: &Colors) -> El {
    let panel = col().key("sidebar-tokens").w_full().h(TOKEN_HEIGHT).px(9.).py(7.).gap(7.)
        .radius(9.).hover_fill(c.hover).cursor(Cursor::Pointer)
        .role("button").focusable(true).press_on_return().label("Show token usage for the last 28 days")
        .on_press(|s: &mut State| {
            s.insights.range = 1;
            s.insights.open_usage(&mut s.surfaces);
        });
    let Some(data) = s.insights.data.as_ref().filter(|d| d.readable) else {
        return panel.child(label(if s.insights.failed || s.insights.data.as_ref().is_some_and(|d| !d.refreshing) {
            "Token usage unavailable"
        } else { "Loading token usage…" }, META, c.muted));
    };
    let range = &data.ranges[1];
    panel.child(row().w_full().gap(5.).items_center()
        .child(label(&count(range.tokens), NAV, c.text))
        .child(label("tokens", META, c.secondary))
        .child(el().grow(1.))
        .child(label("28 days", META, c.muted)))
        .child(token_chart(range, c, true))
}

fn heatmap(data: &Usage, c: &Colors) -> El {
    let mut grid = row().w_full().gap(3.);
    let max = data.days.iter().map(|d| d.tokens).max().unwrap_or(0).max(1) as f32;
    for week in data.days.chunks(7) {
        let mut column = col().w(0.).grow(1.).gap(3.);
        for day in week {
            let intensity = if day.tokens == 0 { 0. } else { 0.18 + 0.82 * (day.tokens as f32 / max).sqrt() };
            column = column.child(
                el().w_full().h(8.).radius(2.).fill(c.text.alpha(0.09).mix(mint(c), intensity)).help(format!(
                    "{} · {} tokens",
                    day.day,
                    count(day.tokens)
                )),
            );
        }
        grid = grid.child(column);
    }
    grid
}

pub(super) const LANES: rune::Icon = rune::Icon {
    name: "agent-lanes",
    view: 24.,
    body: r#"<path d="M3 5h10M10 12h11M4 19h12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>"#,
};

const WINDOWS: [(u64, &str); 8] = [
    (30_000, "30s"),
    (60_000, "1m"),
    (120_000, "2m"),
    (300_000, "5m"),
    (900_000, "15m"),
    (1_800_000, "30m"),
    (3_600_000, "1h"),
    (86_400_000, "24h"),
];

pub(super) fn open_lanes(s: &mut State) {
    s.insights.lanes_open = true;
    s.insights.window_index = 3;
    s.insights.history_end = None;
}

fn usage_state(s: &State, c: &Colors) -> El {
    let text = if s.insights.failed {
        "Usage unavailable"
    } else if s.insights.data.as_ref().is_none_or(|d| d.refreshing) {
        "Reading provider usage…"
    } else {
        "No recorded usage"
    };
    label(text, META, c.secondary)
}

pub(super) fn details(s: &State, c: &Colors) -> El {
    let header = row()
        .w_full()
        .items_center()
        .pb(9.)
        .child(
            utility("usage-back", "Back to activity", c)
                .px(9.)
                .gap(8.)
                .cursor(Cursor::Pointer)
                .child(rail_mark(glyph(&crate::hugeicons::ARROW_LEFT, 16., c.secondary)))
                .child(label("AI usage", NAV, c.text))
                .on_press(|s: &mut State| {
                    s.surfaces.cancel_redeem_credit();
                    s.insights.panel = Panel::Home;
                }),
        )
        .child(el().grow(1.))
        .child(
            utility("usage-refresh", "Refresh usage", c)
                .px(8.)
                .gap(4.)
                .cursor(Cursor::Pointer)
                .on_press(|s: &mut State| {
                    s.insights.next = 0.;
                    s.surfaces.load_rail_limits(true);
                })
                .child(glyph(&crate::hugeicons::REFRESH, 15., c.secondary)),
        );
    let panel = col().w_full().grow(1.).min_h(0.).child(header);
    let loading = (s.insights.data.is_none() && !s.insights.failed)
        || (s.surfaces.usage.is_none() && s.surfaces.usage_load.is_pending())
        || (s.surfaces.providers_data.is_none() && s.surfaces.providers_load.is_pending());
    if loading {
        let mut placeholder = col().w_full().gap(12.);
        for height in [92., 32., 132.] {
            placeholder = placeholder.child(el().w_full().h(height).radius(12.).fill(c.text.alpha(0.045)));
        }
        return panel.child(placeholder.a11y_hidden());
    }
    let mut body = col()
        .key("usage-content")
        .transition(rune::Transition::offset(0., 5.).combined(rune::Transition::opacity()))
        .transition_motion(rune::Curve::tween(0.24, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
        .w_full()
        .min_h(0.)
        .grow(1.)
        .gap(13.)
        .pb(14.)
        .scroll_edge_fade(8.)
        .scroll(ScrollSpec { stick_bottom: false });
    if let Some(limits) = s.surfaces.rail_limits(
        s.insights.limit.as_deref(),
        |s: &mut State, id| {
            s.insights.limit = id;
            s.surfaces.pending_credit_redeem = None;
        },
        |s| &mut s.surfaces,
        c,
    ) {
        body = body.child(card(limits, c));
    }
    let Some(d) = s.insights.data.as_ref().filter(|d| d.readable) else {
        return panel.child(body.child(usage_state(s, c)));
    };
    let mut ranges = row().w_full().padding(3.);
    for (i, name) in ["7 days", "28 days", "Lifetime"].into_iter().enumerate() {
        let button = el()
            .key(format!("usage-range-{i}"))
            .w(0.)
            .grow(1.)
            .h(26.)
            .center()
            .radius(6.)
            .role("button")
            .focusable(true)
            .cursor(Cursor::Pointer)
            .label(name)
            .hover_fill(c.hover)
            .on_press(move |s: &mut State| s.insights.range = i)
            .child(label(name, META, c.text));
        ranges = ranges.child(if i == s.insights.range { rail_selected(button, c) } else { button });
    }
    let range = &d.ranges[s.insights.range];
    body = body.child(well(ranges, c, 10.));
    let mut models = col()
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(label("Tokens used", META, c.secondary))
        .child(label(&count(range.tokens), TextStyle::new(25., 500.).lh(28.), c.text));
    let chart = token_chart(range, c, false);
    body = body.child(card(models.child(chart), c));
    models = col().w_full().px(9.).gap(8.).child(label("Top models", SECTION, c.secondary));
    for m in &range.models {
        let fraction = m.tokens as f32 / range.tokens.max(1) as f32;
        models = models
            .child(
                row()
                    .w_full()
                    .items_center()
                    .gap(5.)
                    .child(worker_model_line(s, Some(&m.provider), Some(&m.model), c))
                    .child(el().grow(1.))
                    .child(label(&count(m.tokens), META, c.secondary)),
            )
            .child(
                row()
                    .w_full()
                    .h(5.)
                    .radius(3.)
                    .fill(c.text.alpha(0.08))
                    .child(el().w(0.).grow(fraction).h(5.).radius(3.).fill(mint(c)))
                    .child(el().w(0.).grow(1. - fraction)),
            );
    }
    body = body.child(models).child(card(
        col()
            .w_full()
            .padding(12.)
            .gap(12.)
            .child(row().w_full().child(metric("Streak", &format!("{} days", d.streak), c)).child(metric(
                "Best",
                &format!("{} days", d.best),
                c,
            )))
            .child(heatmap(d, c))
            .child(
                row()
                    .w_full()
                    .items_center()
                    .child(label("Last 21 weeks", META, c.secondary))
                    .child(el().grow(1.))
                    .child(label("Less", BADGE, c.muted))
                    .children(
                        [0.15, 0.38, 0.66, 1.]
                            .into_iter()
                            .map(|v| el().size(7., 7.).ml(3.).radius(2.).fill(mint(c).alpha(v))),
                    )
                    .child(label("More", BADGE, c.muted).pl(4.)),
            )
            .child(el().w_full().h(1.).fill(c.edge_top))
            .child(
                row()
                    .w_full()
                    .help(format!(
                        "Lifetime usage across providers since {} · Includes cached tokens",
                        d.first.as_deref().unwrap_or("first activity")
                    ))
                    .child(metric("Active days", &d.active.to_string(), c))
                    .child(metric("Sessions", &d.sessions.to_string(), c)),
            ),
        c,
    ));
    if s.insights.failed {
        body = body.child(label("Refresh failed · Showing last usage", META, c.waiting));
    } else if d.partial || d.refreshing {
        body = body.child(label(if d.refreshing { "Updating…" } else { "Partial usage data" }, META, c.waiting));
    }
    panel.child(body)
}

struct Lane<'a> {
    branch: Option<&'a str>,
    worktree: Option<&'a str>,
    project: &'a str,
    id: &'a str,
    thread: String,
    title: String,
    status: &'a str,
    preview: Option<&'a str>,
    driver: Option<&'a str>,
    model: Option<&'a str>,
    start: Option<u64>,
    end: Option<u64>,
}

impl Lane<'_> {
    fn running(&self) -> bool {
        matches!(self.status, "Working" | "Starting" | "Waiting")
    }
    fn tint(&self, c: &Colors) -> Color {
        if self.status == "Failed" {
            c.error
        } else if feed_rank(self.status) == 0 {
            Color { r: 0.96, g: 0.69, b: 0.33, a: 1. }
        } else if self.running() {
            blue(c)
        } else if self.status == "Finished" {
            mint(c)
        } else {
            c.secondary
        }
    }
    fn action(&self, node: El, now: u64) -> El {
        let node = node
            .key(format!("lane-{}", self.thread))
            .help(format!(
                "{} · {} · {} · {}{}",
                self.title,
                self.model.unwrap_or("Unknown model"),
                self.status,
                self.elapsed(now),
                self.preview.map_or(String::new(), |p| format!("\n{p}"))
            ))
            .frame_motion(RAIL_MOTION)
            .transition(rune::Transition::offset(0., 7.).combined(rune::Transition::opacity()));
        if self.id.is_empty() {
            return node;
        }
        let page = Page::Worker { project: self.id.to_owned(), thread: self.thread.clone() };
        node.role("button")
            .label(self.title.clone())
            .focusable(true)
            .cursor(Cursor::Pointer)
            .on_press(move |s: &mut State| s.open(page.clone()))
    }
    fn elapsed(&self, now: u64) -> String {
        let Some(start) = self.start else {
            return String::new();
        };
        let seconds = self.end.unwrap_or(now).saturating_sub(start) / 1000;
        format!("{}:{:02}", seconds / 60, seconds % 60)
    }
}

fn blue(c: &Colors) -> Color {
    if c.dark { Color { r: 0.07, g: 0.47, b: 1., a: 1. } } else { c.accent }
}

pub(super) fn demo_run(s: &State, i: usize) -> (&'static str, &'static str, u64, u64) {
    let (driver, model) = match i {
        3 => ("antigravity", "gemini-4-neon"),
        4 => ("grok", "grok-4.7"),
        1 => ("codex", "gpt-6.1-terra"),
        _ => ("codex", "gpt-6-astra"),
    };
    let initial = [260, 158, 185, 115, 62, 285, 256, 202][i] * 1000;
    let age = initial + s.insights.tick.saturating_sub(s.insights.demo_started.unwrap_or(0)) * 1000;
    (driver, model, initial, age)
}

fn lanes(s: &State, now: u64) -> Vec<Lane<'_>> {
    if s.preview_demo {
        return DEMO_JOBS
            .iter()
            .enumerate()
            .map(|(i, job)| {
                let status = demo_state(s, i).1;
                let (driver, model, initial, age) = demo_run(s, i);
                Lane {
                    branch: Some(
                        [
                            "fix/offline-sync",
                            "feat/csv-import",
                            "copy/alerts",
                            "perf/map-tiles",
                            "feat/search",
                            "feat/shortcuts",
                            "fix/retries",
                            "theme/night",
                        ][i],
                    ),
                    worktree: Some(job.title),
                    project: job.project,
                    id: "",
                    thread: i.to_string(),
                    title: job.title.into(),
                    status,
                    preview: Some(job.steps[demo_state(s, i).0.min(2)]),
                    driver: Some(driver),
                    model: Some(model),
                    start: Some(now.saturating_sub(age)),
                    end: (status == "Finished").then(|| now.saturating_sub(age - initial * 2 / 3)),
                }
            })
            .collect();
    }
    let mut list = Vec::new();
    for p in &s.catalog.project_bots {
        for (w, status) in TeamRoster::new(s, p).workers {
            let status = match status {
                Some("Snoozed") if w.run.snooze.as_ref().is_some_and(|wait| wait.kind == "checkout") => "Checkout wait",
                Some("Snoozed") | None => continue,
                Some(status) => status,
            };
            list.push(Lane {
                branch: w.run.branch.as_deref(),
                worktree: w.run.worktree.as_deref(),
                project: &p.name,
                id: &p.id,
                thread: w.thread_id.clone(),
                title: w.task_title(),
                status,
                preview: w.preview.as_deref(),
                driver: w.run.driver_kind.as_deref(),
                model: w.run.model.as_deref(),
                start: w.run.timing.as_ref().map(|t| t.start_ms),
                end: if status == "Checkout wait" { None } else { w.run.timing.as_ref().and_then(|t| t.end_ms) },
            });
        }
        for w in p.settled_workers() {
            let Some(t) = &w.timing else { continue };
            if t.end_ms.is_none() || p.workers.iter().any(|live| live.thread_id == w.thread_id) {
                continue;
            }
            list.push(Lane {
                branch: w.branch.as_deref(),
                worktree: w.worktree.as_deref(),
                project: &p.name,
                id: &p.id,
                thread: w.thread_id.clone(),
                title: w.task_title(),
                status: w.status_label(),
                preview: None,
                driver: w.driver_kind.as_deref(),
                model: w.model.as_deref(),
                start: Some(t.start_ms),
                end: t.end_ms,
            });
        }
    }
    list.sort_by_key(|l| (l.end.is_some(), std::cmp::Reverse(l.start)));
    list
}

fn child_lanes<'a>(s: &'a State, lane: &Lane<'a>) -> Vec<Lane<'a>> {
    if s.preview_demo && lane.thread == "0" {
        return ["Reproduce missing edits", "Check the merged notes"]
            .into_iter()
            .enumerate()
            .map(|(i, title)| Lane {
                id: "",
                branch: None,
                worktree: None,
                project: lane.project,
                thread: format!("demo-helper-{i}"),
                title: title.into(),
                status: if i == 0 { "Finished" } else { lane.status },
                preview: None,
                driver: Some("codex"),
                model: Some("gpt-6-astra"),
                start: lane.start.map(|t| t + if i == 0 { 26_000 } else { 148_000 }),
                end: if i == 0 { lane.start.map(|t| t + 138_000) } else { lane.end },
            })
            .collect();
    }
    let Some(children) =
        s.catalog.project_bots.iter().find(|p| p.id == lane.id).and_then(|p| p.subagents.get(&lane.thread))
    else {
        return Vec::new();
    };
    children
        .iter()
        .map(|child| {
            let run = &child.run;
            let status = if run.attention.is_some() {
                "Needs you"
            } else {
                run.non_attention_activity().unwrap_or_else(|| run.status_label())
            };
            Lane {
                id: lane.id,
                branch: None,
                worktree: None,
                project: lane.project,
                thread: child.thread_id.clone(),
                title: child.task_title(),
                status,
                preview: None,
                driver: run.driver_kind.as_deref(),
                model: run.model.as_deref(),
                start: run.timing.as_ref().map(|t| t.start_ms),
                end: run.timing.as_ref().and_then(|t| t.end_ms),
            }
        })
        .collect()
}

struct Track<'a> {
    tasks: Vec<Lane<'a>>,
    parent: Option<usize>,
}

fn tracks<'a>(s: &'a State, mut list: Vec<Lane<'a>>, origin: u64, end: u64) -> Vec<Track<'a>> {
    // Share a row for sequential runs. Concurrent threads need distinct hit targets.
    list.sort_by_key(|l| (l.project, l.id, l.start));
    let mut rows: Vec<Track> = Vec::new();
    for lane in list {
        let mut helpers = child_lanes(s, &lane);
        helpers.retain(|child| child.start.is_none_or(|t| t <= end) && child.end.is_none_or(|t| t > origin));
        helpers.sort_by_key(|child| child.start);
        if helpers.is_empty()
            && let Some(row) = rows.last_mut()
            && row.parent.is_none()
            && let Some(last) = row.tasks.last()
            && (last.id, last.project) == (lane.id, lane.project)
            && (last.branch, last.worktree) == (lane.branch, lane.worktree)
            && last.end.zip(lane.start).is_some_and(|(end, start)| end <= start)
        {
            row.tasks.push(lane);
            continue;
        }
        let index = rows.len();
        rows.push(Track { tasks: vec![lane], parent: None });
        rows.extend(helpers.into_iter().map(|task| Track { tasks: vec![task], parent: Some(index) }));
    }
    rows
}

const ROW: f32 = 52.;
const GROUP: f32 = 34.;

fn projects<'a, 'b>(rows: &'a [Track<'b>]) -> impl Iterator<Item = (&'a [Track<'b>], usize, bool)> {
    rows.chunk_by(|a, b| {
        let (a, b) = (&a.tasks[0], &b.tasks[0]);
        (a.id, a.project) == (b.id, b.project)
    })
    .map(|group| {
        let roots = group.iter().filter(|t| t.parent.is_none());
        let grouped = roots.clone().count() > 1 || group[0].tasks[0].worktree.is_some();
        let count = roots.map(|track| track.tasks.len()).sum();
        (group, count, grouped)
    })
}
#[derive(Clone, Copy)]
struct LaneWindow {
    end: u64,
    latest: u64,
    earliest: u64,
    span: u64,
    clock: u64,
}

fn time_ago(ms: u64) -> String {
    let seconds = ms / 1000;
    if seconds >= 86400 {
        format!("{}d {}h", seconds / 86400, seconds / 3600 % 24)
    } else if seconds >= 3600 {
        format!("{}h {}m", seconds / 3600, seconds / 60 % 60)
    } else if seconds >= 60 && seconds % 60 != 0 {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    } else if seconds >= 60 {
        format!("{}m", seconds / 60)
    } else {
        format!("{seconds}s")
    }
}

fn chart(s: &State, c: &Colors, rows: &[Track], width: f32, view: LaneWindow, viewport: f32) -> El {
    let LaneWindow { end: now, latest, earliest, span: window, clock } = view;
    let live = now == clock;
    let left = (width * 0.31).clamp(144., 218.);
    let plot = width - left;
    let steps = if plot < 440. {
        3
    } else if window == 300000 || window == 900000 {
        5
    } else {
        6
    };
    let origin = now.saturating_sub(window);
    let x = |t: u64| (t.saturating_sub(origin) as f32 / window as f32).min(1.) * plot;
    let mut axis = el().w(width).h(30.).child(label("Drag to explore", META, c.muted).absolute(0., 6.));
    let sky = blue(c).mix(c.text, if c.dark { 0.25 } else { 0. });
    let age_label = |offset: u64| {
        let age = clock - now + offset;
        if window < 300_000 && age >= 3_600_000 {
            format!("−{}:{:02}:{:02}", age / 3_600_000, age / 60_000 % 60, age / 1000 % 60)
        } else {
            let precision = if window >= 300_000 { 60_000 } else { 1000 };
            let rounded = (age + precision / 2) / precision * precision;
            format!("−{}", time_ago(if rounded == 0 { age } else { rounded }))
        }
    };
    for i in 0..steps {
        let offset = window * (steps - i) / steps;
        let text = age_label(offset);
        axis = axis.child(
            el().size(78., 24.)
                .center()
                .absolute(left + plot * i as f32 / steps as f32 - 39., 2.)
                .child(label(&text, META, c.muted)),
        );
    }
    let edge = if live { "now".to_owned() } else { age_label(0) };
    axis = axis.child(
        row()
            .w(width)
            .h(29.)
            .items_center()
            .child(el().grow(1.))
            .child(label(&edge, BADGE, sky).px(5.).py(2.).radius(5.).fill(blue(c).alpha(0.16))),
    );
    let mut body = col().w(width);
    let motion = s.activity.motion_allowed(s.surfaces.motion_enabled());
    let tracks = projects(rows).flat_map(|(group, count, grouped)| {
        group.iter().enumerate().map(move |(i, track)| (track, grouped, i == 0, count))
    });
    for (index, (track, grouped, first, count)) in tracks.enumerate() {
        let project = &track.tasks[0];
        if grouped && first {
            body = body.child(
                row()
                    .w_full()
                    .h(GROUP)
                    .gap(8.)
                    .items_center()
                    .child(project_mark(s, project.id, project.project, 21., c))
                    .child(label(project.project, NAV, c.text).shrink().min_w(0.).truncate())
                    .child(label(&format!("{count} thread{}", if count == 1 { "" } else { "s" }), META, c.muted))
                    .child(el().grow(1.).h(1.).fill(c.edge_soft)),
            );
        }
        let latest = track.tasks.last().unwrap();
        let sub = track.parent.is_some();
        let name = if sub {
            "Subagent"
        } else if grouped {
            latest.branch.or(latest.worktree).unwrap_or(&latest.title)
        } else {
            latest.project
        };
        let detail = match (latest.branch, latest.worktree) {
            (Some(branch), Some(tree)) => format!("{branch} · Worktree {tree}"),
            (_, Some(tree)) => format!("Worktree {tree}"),
            (Some(branch), _) => format!("{branch} · Project folder"),
            _ => latest.title.clone(),
        };
        let mut identity =
            row().w_full().items_center().gap(5.).child(label(name, NAV, c.text).min_w(0.).shrink().truncate());
        if !latest.running() && !(grouped && latest.status == "Finished") {
            let text = if latest.status == "Finished" { "Idle" } else { latest.status };
            let tone = if text == "Idle" { c.secondary } else { latest.tint(c) };
            identity = identity.child(label(text, BADGE, tone).px(5.).py(2.).radius(4.).fill(tone.alpha(0.10)));
        }
        let info = row()
            .pl(if sub {
                24.
            } else if grouped {
                5.
            } else {
                0.
            })
            .w(left)
            .pr(12.)
            .gap(9.)
            .items_center()
            .child(if sub {
                el().size(25., 25.).center().radius(7.).border(1., c.edge).child(glyph(&LANES, 14., sky))
            } else if grouped {
                el().size(16., 20.).center().child(glyph(
                    if latest.worktree.is_some() { &crate::hugeicons::GIT_BRANCH } else { &crate::hugeicons::FOLDER },
                    15.,
                    if latest.running() { sky } else { c.muted },
                ))
            } else {
                project_mark(s, latest.id, latest.project, 25., c)
            })
            .child(col().grow(1.).min_w(0.).gap(3.).child(identity).child(worker_model_line(
                s,
                latest.driver,
                latest.model,
                c,
            )))
            .help(detail);
        let info = if grouped && !sub && !latest.id.is_empty() {
            let page = Page::Worker { project: latest.id.to_owned(), thread: latest.thread.clone() };
            info.cursor(Cursor::Pointer)
                .radius(6.)
                .hover_fill(c.edge_soft)
                .on_press(move |s: &mut State| s.open(page.clone()))
        } else {
            info
        };
        let mut line = row().key(format!("track-{}", track.tasks[0].thread)).w(width).h(ROW).items_center().child(info);
        for i in 1..steps {
            line = line.child(
                el().size(1., ROW)
                    .border_sides([0., 0., 0., 1.], c.text.alpha(0.075))
                    .border_dash(1., 5.5)
                    .absolute(left + plot * i as f32 / steps as f32, 0.),
            );
        }
        if !grouped && (index + 1 == rows.len() || rows[index + 1].tasks[0].project != latest.project) {
            line = line.child(el().absolute(left, ROW - 1.).size(plot, 1.).fill(c.edge_soft));
        }
        if let Some(parent) = track.parent
            && let Some(start) = latest.start
        {
            let source = &rows[parent].tasks[0];
            let from = x(source.end.unwrap_or(start).min(start));
            let to = x(start);
            let rise = (index - parent) as f32 * ROW;
            let color = sky.alpha(0.55);
            // A single gentle bend with evenly spaced dashes, ending at the child's left edge.
            let start_x = from.min((to - 8.).max(0.)).max(x(source.start.unwrap_or(start)));
            let end_x = (to - 2.).max(0.);
            let n = ((rise - 14.).hypot(end_x - start_x) / 5.).ceil().max(1.) as usize;
            for j in 0..=n {
                let t = j as f32 / n as f32;
                let px = start_x + (end_x - start_x) * t * t * (3. - 2. * t);
                line = line.child(
                    el().size(1.5, 2.).radius(0.75).fill(color).absolute(left + px, 41. - rise + (rise - 16.) * t),
                );
            }
        }

        for task in &track.tasks {
            let right = x(task.end.unwrap_or(now));
            let start = task.start.map(x).unwrap_or(right);
            let w = (right - start).max(6.).min(plot);
            let pos = (right - w).max(0.);
            let idle = task.status == "Finished";
            let tone = if idle {
                c.secondary
            } else if task.running() {
                sky
            } else {
                task.tint(c)
            };
            let mut bar = row()
                .size(w, 30.)
                .radius(6.)
                .clip_rounded(6.)
                .items_center()
                .fill(if idle {
                    c.text.alpha(if w <= 68. { 0.19 } else { 0.08 })
                } else {
                    task.tint(c).alpha(0.20)
                })
                .hover_fill(tone.alpha(0.24));
            if task.running() {
                bar = bar.border_sides([0., 2., 0., 0.], sky.alpha(0.86));
                if motion {
                    let band = (w * 0.55).clamp(20., 136.);
                    bar = bar.child(
                        el().key(format!("shine-{}", task.thread))
                            .size(band, 30.)
                            .absolute(-band, 0.)
                            .linear_gradient(
                                90.,
                                [(0., sky.alpha(0.)), (0.5, sky.alpha(0.23)), (1., sky.alpha(0.))],
                            )
                            .looping(
                                rune::LoopSpec::slide(2.25, [0., 0.], [1. + w / band, 0.])
                                    .easing(rune::Easing::LINEAR),
                            ),
                    );
                }
            }
            // Keep short runs to a centered mark. Never float a title into a different time slot.
            if w >= 23. {
                if w < 122. {
                    bar = bar.center().child(provider_mark(s, task.driver, 14., c));
                } else {
                    bar = bar
                        .px(8.)
                        .gap(6.)
                        .child(provider_mark(s, task.driver, 14., c))
                        .child(label(&task.title, SECTION, tone).min_w(0.).grow(1.).truncate());
                }
            }
            let target = el().size(w, 30.).absolute(left + pos, 11.).child(bar);
            line = line.child(if sub {
                target.help(format!("{} · {} · {}", task.title, task.status, task.elapsed(now)))
            } else {
                task.action(target, clock)
            });
        }
        body = body.child(line);
    }
    if rows.is_empty() {
        body = body.child(el().w_full().h(viewport).center().child(label(
            "No runs in this interval",
            META,
            c.secondary,
        )));
    }
    col()
        .key("lane-pan")
        .w_full()
        .px(18.)
        .pb(12.)
        .cursor(Cursor::Grab)
        .on_drag(move |s: &mut State, d, _| {
            let state = &mut s.insights;
            if d.phase == rune::Phase::Down {
                state.drag_start = (now, state.history_end);
                state.history_height = viewport;
            } else if d.cancelled() {
                state.history_end = state.drag_start.1;
            } else if d.dx.abs() > 3. || state.history_end != state.drag_start.1 {
                let shift = (d.dx as f64 * window as f64 / plot as f64).round() as i64;
                let next = state.drag_start.0.saturating_add_signed(-shift).clamp(earliest, latest);
                state.history_end = (next < latest).then_some(next);
            }
        })
        .child(axis)
        .child(col().w(width).h(viewport).scroll(ScrollSpec { stick_bottom: false }).child(body))
}

pub(super) fn lanes_popover(s: &State, c: &Colors, size: (f32, f32)) -> El {
    let width = (size.0 - 48.).min(910.);
    let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
    let (window, window_name) = WINDOWS[s.insights.window_index];
    // Follow the clock during work. Once idle, keep the latest batch in view.
    let mut list = lanes(s, now);
    let last = list.iter().map(|l| l.end.unwrap_or(now)).max().unwrap_or(now).min(now);
    let latest = if now - last < 15_000 { now } else { last };
    let earliest = list.iter().filter_map(|l| l.start).min().unwrap_or(latest).saturating_add(window).min(latest);
    let end = s.insights.history_end.unwrap_or(latest).clamp(earliest, latest);
    let browsing = s.insights.history_end.is_some();
    let live = end == now;
    let origin = end.saturating_sub(window);
    let previous = list.iter().filter_map(|l| l.end).filter(|t| *t <= origin).max();
    let next = list.iter().filter_map(|l| l.start).filter(|t| *t > end).min();
    list.retain(|l| l.start.map_or(!browsing, |t| t <= end) && l.end.is_none_or(|t| t > origin));
    let rows = tracks(s, list, origin, end);
    let view = LaneWindow { end, latest, earliest, span: window, clock: now };
    let viewport = if browsing {
        s.insights.history_height.min((size.1 - 174.).max(65.))
    } else {
        (rows.len() as f32 * ROW + projects(&rows).filter(|(_, _, grouped)| *grouped).count() as f32 * GROUP).max(108.).min((size.1 - 174.).max(65.))
    };
    let all = rows.iter().flat_map(|row| row.tasks.iter());
    let running = all.clone().filter(|l| l.running()).count();
    let header = row()
        .w_full()
        .h(56.)
        .px(14.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge)
        .child(glyph(&LANES, 16., blue(c)))
        .child(label("Agents", NAV, c.text))
        .child(el().size(6., 6.).radius(3.).fill(if running > 0 { blue(c) } else { c.muted }))
        .child(label(
            &if browsing {
                "History".to_owned()
            } else if live {
                format!("{running} running")
            } else {
                format!("Ended {} ago", time_ago(now - latest))
            },
            META,
            c.secondary,
        ))
        .children({
            let attention = all.clone().filter(|l| feed_rank(l.status) == 0).count();
            (attention > 0 && width > 640.).then(|| {
                row().px(7.).h(22.).items_center().radius(5.).fill(c.waiting.alpha(0.12)).child(label(
                    &format!("{attention} needs you"),
                    META,
                    Color { r: 0.98, g: 0.55, b: 0.16, a: 1. },
                ))
            })
        })
        .child(el().grow(1.))
        .child(if browsing {
            utility("lane-latest", "Return to latest activity", c)
                .child(label("Latest", SECTION, blue(c)))
                .on_press(|s: &mut State| s.insights.history_end = None)
        } else {
            utility("activity-demo", "Toggle demo activity", c)
                .child(label(
                    if s.preview_demo { "Exit demo" } else { "Demo" },
                    META,
                    if s.preview_demo { blue(c) } else { c.secondary },
                ))
                .on_press(|s: &mut State| {
                    s.preview_demo = !s.preview_demo;
                    s.demo_overrides.clear();
                    s.finished_open = false;
                    s.preview_event = None;
                    s.preview_next = 0.;
                    s.preview_step = 0;
                    s.insights.demo_started = Some(s.insights.tick);

                    s.insights.window_index = 3;
                    s.insights.history_end = None;
                })
        })
        .child(
            utility("lane-earlier", "Earlier runs", c)
                .px(6.)
                .disabled(end <= earliest)
                .child(glyph(&icons::CHEVRON_LEFT, 13., c.secondary))
                .on_press(move |s: &mut State| {
                    s.insights.history_height = viewport;
                    s.insights.history_end = Some(previous.unwrap_or(origin).max(earliest));
                }),
        )
        .child(
            utility("lane-later", "Later runs", c)
                .px(6.)
                .disabled(!browsing)
                .child(glyph(&icons::CHEVRON_RIGHT, 13., c.secondary))
                .on_press(move |s: &mut State| {
                    let to = next.unwrap_or(end).saturating_add(window);
                    s.insights.history_end = (to < latest).then_some(to);
                }),
        )
        .child(well(
            row()
                .padding(2.)
                .items_center()
                .child(
                    utility("lane-shorter", "Show less time", c)
                        .px(0.)
                        .min_h(24.)
                        .w(26.)
                        .center()
                        .disabled(s.insights.window_index == 0)
                        .child(el().size(11., 1.5).radius(1.).fill(c.secondary))
                        .on_press(|s: &mut State| {
                            s.insights.window_index = s.insights.window_index.saturating_sub(1)
                        }),
                )
                .child(el().w(38.).center().child(label(window_name, SECTION, c.text)))
                .child(
                    utility("lane-longer", "Show more time", c)
                        .px(0.)
                        .min_h(24.)
                        .w(26.)
                        .center()
                        .disabled(s.insights.window_index + 1 == WINDOWS.len())
                        .child(glyph(&crate::hugeicons::PLUS, 14., c.secondary))
                        .on_press(|s: &mut State| {
                            s.insights.window_index = (s.insights.window_index + 1).min(WINDOWS.len() - 1)
                        }),
                ),
            c,
            9.,
        ))
        .child(
            utility("lane-close", "Close activity", c)
                .child(glyph(&crate::hugeicons::CANCEL, 15., c.secondary))
                .on_press(|s: &mut State| s.insights.lanes_open = false),
        );
    let content = if rows.is_empty() && !browsing {
        col().w_full().h(155.).center().gap(10.).child(mark(s, None, 30., c)).child(label(
            "No activity in this window",
            NAV,
            c.secondary,
        ))
    } else {
        chart(s, c, &rows, width - 36., view, viewport)
    };
    let panel = floating_surface(
        col().key("activity-window").w(width).max_h(size.1 - 60.).child(header).child(content),
        c,
        16.,
    )
    .transition(rune::Transition::scale(0.98).combined(rune::Transition::opacity()))
    .on_background_press(|_: &mut State| {});
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .center()
        .fill(Color::BLACK.alpha(0.42))
        .on_background_press(|s: &mut State| s.insights.lanes_open = false)
        .child(panel)
}
