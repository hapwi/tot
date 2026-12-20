use super::*;
use crate::{Host, worker_history::ForegroundRead};
use serde::Deserialize;

#[derive(Default, PartialEq)]
pub(crate) enum Panel {
    #[default]
    Home,
    Projects,
    Stats,
}

#[derive(Default)]
pub(crate) struct Sidebar {
    pub(crate) panel: Panel,
    pub(crate) timeline: bool,
    limit: Option<String>,
    return_panel: Panel,
    next_limits: f64,
    range: usize,
    tree: bool,
    window_index: usize,
    folded: std::collections::HashSet<String>,
    expanded: std::collections::HashSet<String>,
    scroll: std::rc::Rc<std::cell::Cell<[f32; 2]>>,
    drag_origin: [f32; 2],
    center: std::rc::Rc<std::cell::Cell<f32>>,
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
    pub(super) fn home(&self) -> bool {
        self.panel == Panel::Home
    }
    pub(super) fn open_usage(&mut self, surfaces: &mut desktop_surfaces::DesktopSurfacesState) {
        if self.panel != Panel::Stats {
            self.return_panel = std::mem::replace(&mut self.panel, Panel::Stats);
            self.next_limits = 0.;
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
        if self.panel == Panel::Stats && now >= self.next_limits {
            surfaces.load_rail_limits(false);
            self.next_limits = now + 60.;
        }
        let mut changed = self.timeline && self.tick != now as u64;
        self.tick = now as u64;
        self.demo_started.get_or_insert(self.tick);
        if let Some(result) = self.read.take(|| Err(String::new())) {
            self.failed = result.is_err();
            self.data = result.ok();
            self.next = now + if self.data.as_ref().is_some_and(|d| d.refreshing) { 6. } else { 65. };
            changed = true;
        }
        if self.panel == Panel::Stats && now >= self.next && !self.read.is_pending() {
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

fn mint(c: &Colors) -> Color {
    if c.dark { Color { r: 0.32, g: 0.76, b: 0.55, a: 1. } } else { Color { r: 0.05, g: 0.49, b: 0.34, a: 1. } }
}

fn metric(name: &str, value: &str, c: &Colors) -> El {
    col().w(0.).grow(1.).gap(3.).child(label(name, META, c.secondary)).child(label(
        value,
        TextStyle::new(17., 500.).lh(21.),
        c.text,
    ))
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

pub(super) const TREE: rune::Icon = rune::Icon {
    name: "thread-tree",
    view: 24.,
    body: r#"<g stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round"><rect x="8" y="2" width="8" height="6" rx="2"/><rect x="2" y="16" width="7" height="6" rx="2"/><rect x="15" y="16" width="7" height="6" rx="2"/><path d="M12 8v4M5.5 16v-2q0-2 2-2h9q2 0 2 2v2"/></g>"#,
};

pub(super) fn open_tree(s: &mut State) {
    s.insights.tree = true;
    s.insights.timeline = true;

    let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
    s.insights.window_index = if lanes(s, now, 1800000).is_empty() { 2 } else { 0 };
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
            utility(
                "usage-back",
                if s.insights.return_panel == Panel::Projects { "Back to projects" } else { "Back to activity" },
                c,
            )
            .px(9.)
            .gap(8.)
            .cursor(Cursor::Pointer)
            .child(rail_mark(glyph(&crate::hugeicons::ARROW_LEFT, 16., c.secondary)))
            .child(label("AI usage", NAV, c.text))
            .on_press(|s: &mut State| {
                s.surfaces.cancel_redeem_credit();
                s.insights.panel = std::mem::take(&mut s.insights.return_panel);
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
    let mut body = col()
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
    let peak = range.trend.iter().map(|p| p.tokens).max().unwrap_or(0).max(1) as f32;
    let mut chart = row().w_full().gap(3.).h(52.);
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
                .h(52.)
                .help(format!("{span} · {} tokens", count(period.tokens)))
                .child(el().grow(1.))
                .child(
                    el().w_full()
                        .h((period.tokens as f32 / peak * 52.).max(2.))
                        .radius(3.)
                        .fill(if period.tokens == 0 { c.edge } else { mint(c).alpha(0.72) })
                        .frame_motion(RAIL_MOTION),
                ),
        );
    }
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
    body = body
        .child(models)
        .child(card(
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
                .child(label("Last 21 weeks", META, c.secondary)),
            c,
        ))
        .child(
            col()
                .w_full()
                .px(10.)
                .gap(10.)
                .child(label("Lifetime", NAV, c.text))
                .child(row().w_full().child(metric("Active days", &d.active.to_string(), c)).child(metric(
                    "Sessions",
                    &d.sessions.to_string(),
                    c,
                )))
                .child(label(&format!("Recorded since {}", d.first.as_deref().unwrap_or("—")), META, c.secondary))
                .child(label("All providers · Includes cached tokens", META, c.secondary).wrap()),
        );
    if d.partial || d.refreshing {
        body = body.child(label(if d.refreshing { "Updating…" } else { "Partial usage data" }, META, c.waiting));
    }
    panel.child(body)
}

struct Lane<'a> {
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
    fn badge(&self, c: &Colors) -> El {
        let tint = self.tint(c);
        let name = if self.running() {
            "Running"
        } else if self.status == "Finished" {
            "Done"
        } else if feed_rank(self.status) == 0 {
            "Needs you"
        } else {
            self.status
        };
        row()
            .items_center()
            .gap(4.)
            .px(6.)
            .h(19.)
            .radius(5.)
            .fill(tint.alpha(0.13))
            .child(el().size(5., 5.).radius(3.).fill(tint))
            .child(label(name, TextStyle::new(11., 500.).lh(14.), tint))
    }
    fn action(&self, node: El) -> El {
        let node = node
            .key(format!("lane-{}", self.thread))
            .help(format!("{} · {}", self.title, self.status))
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

fn lanes(s: &State, now: u64, window: u64) -> Vec<Lane<'_>> {
    if s.preview_demo {
        return DEMO_JOBS
            .iter()
            .enumerate()
            .map(|(i, job)| {
                let status = demo_state(s, i).1;
                let initial = [1420, 820, 1110, 730, 440, 1600, 1520, 1240][i] * 1000;
                let age = initial + s.insights.tick.saturating_sub(s.insights.demo_started.unwrap_or(0)) * 1000;
                Lane {
                    project: job.project,
                    id: "",
                    thread: i.to_string(),
                    title: job.title.into(),
                    status,
                    preview: Some(job.steps[demo_state(s, i).0.min(2)]),
                    driver: Some("codex"),
                    model: Some(if i % 2 == 0 { "gpt-6.1-terra" } else { "gpt-6-astra" }),
                    start: Some(now.saturating_sub(age)),
                    end: (status == "Finished").then(|| now.saturating_sub(age - initial * 2 / 3)),
                }
            })
            .collect();
    }
    let mut list = Vec::new();
    for p in &s.catalog.project_bots {
        for (w, status) in TeamRoster::new(s, p).workers {
            let Some(status) = status.filter(|x| *x != "Snoozed") else { continue };
            list.push(Lane {
                project: &p.name,
                id: &p.id,
                thread: w.thread_id.clone(),
                title: w.task_title(),
                status,
                preview: w.preview.as_deref(),
                driver: w.run.driver_kind.as_deref(),
                model: w.run.model.as_deref(),
                start: w.run.timing.as_ref().map(|t| t.start_ms),
                end: w.run.timing.as_ref().and_then(|t| t.end_ms),
            });
        }
        for w in p.settled_workers() {
            let Some(t) = &w.timing else { continue };
            if !t.end_ms.is_some_and(|end| end >= now.saturating_sub(window))
                || p.workers.iter().any(|live| live.thread_id == w.thread_id)
            {
                continue;
            }
            list.push(Lane {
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

fn chart(s: &State, c: &Colors, list: &[Lane], width: f32, now: u64, window: u64) -> El {
    // Use the actual span of the selected tasks. Short jobs should remain visible
    // when a batch finishes in seconds and the history filter spans hours.
    let end = list.iter().map(|l| l.end.unwrap_or(now)).max().unwrap_or(now);
    let start = list.iter().filter_map(|l| l.start).min().unwrap_or(end).max(now.saturating_sub(window));
    let span = end.saturating_sub(start).max(1_000);
    let origin = end.saturating_sub(span);
    let left = (width * 0.43).min(412.);
    let plot = width - left - 64.;
    let steps = if plot > 420. {
        5
    } else if plot > 240. {
        3
    } else {
        2
    };
    let mut axis =
        row().w(width).h(30.).items_center().child(label("Project / Thread", SECTION, c.secondary).pl(8.).w(left));
    let tick = |ms: u64| {
        let t = ms / 1000;
        if t >= 3600 {
            format!("{}h {:02}m", t / 3600, t / 60 % 60)
        } else if t >= 60 {
            format!("{}:{:02}", t / 60, t % 60)
        } else if ms % 1000 == 0 {
            format!("{t}s")
        } else {
            format!("{:.1}s", ms as f32 / 1000.)
        }
    };
    for i in 0..steps {
        axis = axis.child(label(&tick(i * span / steps), CODE_META, c.muted).w(plot / steps as f32));
    }
    axis = axis
        .child(label("Duration", META, c.secondary).pl(9.))
        .child(label(&tick(span), CODE_META, c.muted).absolute(left + plot - 31., 7.));
    let mut body = col().w(width).child(axis);
    for lane in list {
        let mut line = row()
            .w(width)
            .h(62.)
            .items_center()
            .radius(8.)
            .hover_fill(c.hover)
            .child(
                row()
                    .w(left)
                    .items_center()
                    .gap(9.)
                    .pl(8.)
                    .pr(14.)
                    .child(project_mark(s, lane.id, lane.project, 25., c))
                    .child(
                        col()
                            .grow(1.)
                            .min_w(0.)
                            .gap(3.)
                            .child(
                                row()
                                    .w_full()
                                    .gap(8.)
                                    .items_center()
                                    .child(label(lane.project, NAV, c.text).max_lines(1).shrink())
                                    .child(worker_model_line(s, lane.driver, lane.model, c)),
                            )
                            .child(label(&lane.title, META, c.secondary).max_lines(1).w_full()),
                    )
                    .child(feed_icon(s, c, lane.status, false)),
            )
            .child(el().w(plot))
            .child(label(&lane.elapsed(now), CODE_META, c.secondary).pl(10.));
        for i in 0..=steps {
            line = line.child(
                el().size(1., 62.)
                    .border_sides([0., 0., 0., 1.], c.edge_top)
                    .border_dash(2., 3.)
                    .absolute(left + plot * i as f32 / steps as f32, 0.),
            );
        }
        if let Some(t) = lane.start {
            let x = |at: u64| plot * (at.saturating_sub(origin) as f32 / span as f32).min(1.);
            let right = x(lane.end.unwrap_or(now));
            let w = (right - x(t)).max(4.);
            let tint = lane.tint(c);
            let mark =
                row()
                    .key(format!("bar-{}", lane.thread))
                    .w(w)
                    .h(26.)
                    .items_center()
                    .absolute(left + (right - w).max(0.), 18.)
                    .radius(6.)
                    .clip_rounded(6.)
                    .fill(tint.alpha(if lane.running() { 0.23 } else { 0.13 }))
                    .border_sides([0., 2., 0., 0.], tint.alpha(0.8))
                    .children((w > 100.).then(|| {
                        label(if lane.running() { "Running" } else { lane.status }, SECTION, tint).pl(9.)
                    }))
                    .frame_motion(RAIL_MOTION)
                    .transition(rune::Transition::reveal(rune::Edge::Leading));
            line = line.child(mark);
        }
        body = body.child(lane.action(line));
    }
    let note = if end == now {
        format!("{} elapsed · Live", tick(span))
    } else {
        format!("{} elapsed · Ended {} ago", tick(span), tick(now.saturating_sub(end)))
    };
    body.child(label(&note, META, c.secondary).pt(10.).pl(8.))
}

fn reveal(node: El, edge: rune::Edge, delay: f32, duration: f32) -> El {
    use rune::AnimExt;
    node.transition(rune::Transition::reveal(edge))
        .transition_motion(rune::Curve::tween(duration, rune::Easing::EASE_OUT).delay(delay), rune::Anim::INSTANT)
}

fn child_lanes<'a>(s: &'a State, lane: &Lane<'a>) -> Vec<Lane<'a>> {
    if s.preview_demo && lane.thread == "0" {
        return ["Reproduce missing edits", "Check the merged notes"]
            .into_iter()
            .enumerate()
            .map(|(i, title)| Lane {
                id: "",
                project: lane.project,
                thread: format!("demo-helper-{i}"),
                title: title.into(),
                status: if i == 0 { "Finished" } else { lane.status },
                preview: None,
                driver: Some("codex"),
                model: Some("gpt-6-astra"),
                start: lane.start,
                end: if i == 0 { lane.start.map(|t| t + 32_000) } else { lane.end },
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

fn tree(s: &State, c: &Colors, list: &[Lane], width: f32, now: u64) -> El {
    let mut groups = Vec::new();
    for lane in list {
        let key = (lane.id, lane.project);
        if !groups.contains(&key) {
            groups.push(key);
        }
    }
    // A thread finishing must not move its whole project across the canvas.
    groups.sort_by_key(|&(id, name)| (name, id));
    let visible = &groups;
    let w = 252.;
    let spacing = 18.;
    let viewport = width;
    let width = viewport.max((w + spacing) * groups.len() as f32 - spacing + 48.);
    let ink = blue(c).alpha(0.75);
    let root = row().w(width).h(42.).justify_center().items_center().child(card(
        row()
            .key("tree-root")
            .w(w)
            .h(42.)
            .px(12.)
            .items_center()
            .gap(8.)
            .child(mark(s, None, 22., c))
            .child(label(crate::main_chat_name(), NAV, c.text))
            .child(el().grow(1.))
            .child(label(&format!("{} projects", groups.len()), META, c.secondary)),
        c,
    ));
    let span = (visible.len().saturating_sub(1)) as f32 * (w + spacing);
    // Keep each stroke one fixed thickness. Wipe from the joint outwards,
    // never interpolate a border box into a stem as the branch count changes.
    let mid = width * 0.5;
    let mut bridge =
        el().key(format!("bridge-{}", groups.len())).w(width).h(34.).transition(rune::Transition::none()).child(
            reveal(
                el().key("stem").absolute(mid, 0.).size(1.5, if span > 0. { 18. } else { 34. }).fill(ink),
                rune::Edge::Top,
                0.02,
                0.13,
            ),
        );
    if span > 0. {
        const LEFT: rune::Icon = rune::Icon {
            name: "tree-left",
            view: 18.,
            body: r#"<path d="M18 1H9Q1 1 1 9V18" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
        };
        const RIGHT: rune::Icon = rune::Icon {
            name: "tree-right",
            view: 18.,
            body: r#"<path d="M0 1H9Q17 1 17 9V18" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
        };
        let half = span * 0.5;
        let left = el()
            .key("left-arm")
            .absolute(mid - half, 16.)
            .size(half + 1., 18.)
            .child(glyph(&LEFT, 18., ink).absolute(0., 0.))
            .child(el().absolute(17., 0.25).size(half - 16., 1.5).fill(ink));
        let right = el()
            .key("right-arm")
            .absolute(mid, 16.)
            .size(half + 1., 18.)
            .child(el().absolute(0., 0.25).size(half - 16., 1.5).fill(ink))
            .child(glyph(&RIGHT, 18., ink).absolute(half - 17., 0.));
        bridge = bridge.child(reveal(left, rune::Edge::Trailing, 0.10, 0.22)).child(reveal(
            right,
            rune::Edge::Leading,
            0.10,
            0.22,
        ));
        for i in 1..visible.len() - 1 {
            let x = mid - half + i as f32 * (w + spacing);
            let delay = 0.12 + 0.14 * (x - mid).abs() / half;
            bridge = bridge.child(reveal(
                el().key(format!("drop-{i}")).absolute(x, 17.).size(1.5, 17.).fill(ink),
                rune::Edge::Top,
                delay,
                0.10,
            ));
        }
    }
    let dot = || el().size(7., 7.).radius(4.).border(1.5, blue(c)).fill(c.panel);
    bridge = bridge.child(dot().absolute(width / 2. - 3., 0.));
    // Rune settles off-screen nodes immediately. Reveal the whole row as well,
    // so branches brought into view by initial centering share the same entrance.
    let mut branches =
        reveal(row().key("tree-branches").w(width).gap(spacing).justify_center(), rune::Edge::Top, 0.21, 0.50);
    const CURL: rune::Icon = rune::Icon {
        name: "lane-curl",
        view: 20.,
        body: r#"<path d="M2 0V10Q2 18 10 18H20" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
    };
    use rune::AnimExt;
    for (slot, &(id, project)) in visible.iter().enumerate() {
        let side = slot as f32 - (visible.len() - 1) as f32 * 0.5;
        let delay = 0.16 + 0.10 * (side.abs() / ((visible.len() - 1) as f32 * 0.5).max(1.));
        let key = if id.is_empty() { project } else { id }.to_owned();
        let folded = s.insights.folded.contains(&key);
        let children: Vec<_> = list.iter().filter(|l| (l.id, l.project) == (id, project)).collect();

        let running = children.iter().filter(|l| l.running()).count();
        let header = card(row().w_full().h(44.).gap(7.).items_center().px(10.), c)
            .role("button")
            .focusable(true)
            .cursor(Cursor::Pointer)
            .label(project.to_owned())
            .expanded(!folded)
            .hover_fill(c.active)
            .on_press(move |s: &mut State| {
                if !s.insights.folded.remove(&key) {
                    s.insights.folded.insert(key.clone());
                }
            })
            .child(project_mark(s, id, project, 21., c))
            .child(label(project, NAV, c.text).grow(1.).min_w(0.).truncate())
            .child(if running > 0 {
                label(&format!("{running} running"), META, blue(c))
            } else {
                label(&children.len().to_string(), META, c.secondary)
            })
            .child(glyph(if folded { &icons::CHEVRON_RIGHT } else { &icons::CHEVRON_DOWN }, 12., c.secondary));
        let mut branch = col()
            .key(format!("branch-{id}-{project}"))
            .w(w)
            .frame_motion(RAIL_MOTION)
            .transition(
                rune::Transition::offset(-side.clamp(-1., 1.) * 28., -9.).combined(rune::Transition::opacity()),
            )
            .transition_motion(rune::Curve::tween(0.24, rune::Easing::EASE_OUT).delay(delay), rune::Anim::INSTANT)
            .child(header);
        if !folded {
            let group_key = if id.is_empty() { project } else { id }.to_owned();
            let all = s.insights.expanded.contains(&group_key);
            let limit = if all {
                children.len()
            } else {
                // Keep every current thread visible, even on a busy project.
                let current = children.iter().rposition(|l| l.end.is_none()).map_or(0, |i| i + 1);
                children.len().min(current.max(3))
            };
            for (index, lane) in children.iter().take(limit).enumerate() {
                let nested = child_lanes(s, lane);
                let at = delay + 0.12 + 0.07 * index.min(4) as f32;
                let mut thread = col().w(w).key(format!("thread-{}", lane.thread));
                for (depth, task) in std::iter::once(*lane).chain(nested.iter()).enumerate() {
                    let child = depth > 0;
                    let extra = task.preview.filter(|t| !t.is_empty() && *t != task.title);
                    let height = if extra.is_some() { 94. } else { 75. };
                    let step = height + 8.;
                    let indent = if child { 29. } else { 0. };
                    let mut item = col()
                        .w(w - 29. - indent)
                        .h(height)
                        .px(10.)
                        .py(8.)
                        .gap(5.)
                        .radius(10.)
                        .border(1., c.edge_top)
                        .fill(c.panel.mix(c.active, 0.26))
                        .child(
                            row()
                                .w_full()
                                .items_center()
                                .gap(5.)
                                .child(worker_model_line(s, task.driver, task.model, c))
                                .child(el().grow(1.))
                                .child(label(&task.elapsed(now), CODE_META, c.secondary))
                                .child(task.badge(c)),
                        )
                        .child(
                            label(&task.title, TextStyle::new(13., 500.).lh(17.), c.text)
                                .wrap_anywhere()
                                .max_lines(2)
                                .w_full(),
                        );
                    if let Some(text) = extra {
                        item = item.child(label(text, META, c.secondary).max_lines(1).w_full());
                    }
                    let mut link = el()
                        .size(29., step)
                        .child(el().absolute(11., 0.).size(1.5, 16.).fill(ink))
                        .child(glyph(&CURL, 20., ink).absolute(9.75, 16.));
                    if (!child && index == 0) || depth == 1 {
                        link = link.child(dot().absolute(8., -3.));
                    }
                    let continues = if child { depth < nested.len() } else { index + 1 < limit };
                    if continues {
                        link = link.child(el().absolute(11., 16.).size(1.5, step - 16.).fill(ink));
                    }
                    let start = at + 0.09 * depth.min(4) as f32;
                    let link = reveal(link.key(format!("link-{}", task.thread)), rune::Edge::Top, start, 0.19);
                    let item = item
                        .mt(8.)
                        .key(format!("card-{}", task.thread))
                        .transition(rune::Transition::offset(-10., -6.).combined(rune::Transition::opacity()))
                        .transition_motion(
                            rune::Curve::tween(0.23, rune::Easing::EASE_OUT).delay(start + 0.07),
                            rune::Anim::INSTANT,
                        );
                    let mut node = row().w_full().h(step);
                    if child {
                        let mut rail = el().size(indent, step);
                        if index + 1 < limit {
                            rail = rail.child(el().absolute(11., 0.).size(1.5, step).fill(ink));
                        }
                        node = node.child(rail);
                    }
                    node = node.child(link);
                    let node = if child {
                        node.child(item)
                            .key(format!("subagent-{}", task.thread))
                            .help(format!("Subagent · {} · {}", task.title, task.status))
                    } else {
                        lane.action(node.child(item.hover_fill(c.active)))
                    };
                    thread = thread.child(node.transition(rune::Transition::none()));
                }
                branch = branch.child(thread);
            }
            if all || limit < children.len() {
                let name = if all {
                    "Show fewer".to_string()
                } else {
                    format!("{} more threads", children.len() - limit)
                };
                branch = branch.child(
                    row()
                        .ml(29.)
                        .mt(6.)
                        .h(28.)
                        .radius(7.)
                        .items_center()
                        .justify_center()
                        .role("button")
                        .label(name.clone())
                        .cursor(Cursor::Pointer)
                        .focusable(true)
                        .hover_fill(c.hover)
                        .on_press(move |s: &mut State| {
                            if !s.insights.expanded.remove(&group_key) {
                                s.insights.expanded.insert(group_key.clone());
                            }
                        })
                        .child(label(&name, META, c.secondary)),
                );
            }
        }
        branches = branches.child(branch);
    }
    let offset = s.insights.scroll.clone();
    let center = s.insights.center.clone();
    let middle = (width - viewport) * 0.5;
    let board = col().w(width).pt(25.).child(root).child(bridge).child(branches).pb(26.);
    col()
        .key("tree-canvas")
        .w(viewport)
        .grow(1.)
        .min_h(0.)
        .clip_rounded(0.)
        .scroll_xy()
        .cursor(Cursor::Grab)
        .on_layout_tx(move |_: &mut State, _, tx| tx.scroll_to_instant("tree-canvas", middle, 0.))
        .on_scroll_offset(move |p| {
            offset.set(p.offset);
            center.set(p.max[0] * 0.5);
        })
        .on_drag(|s: &mut State, d, tx| {
            if d.phase == rune::Phase::Down {
                s.insights.drag_origin = s.insights.scroll.get();
            }
            let [x, y] = s.insights.drag_origin;
            if d.cancelled() {
                tx.scroll_to_instant("tree-canvas", x, y);
            } else {
                tx.scroll_to_instant("tree-canvas", x - d.dx, y - d.dy);
            }
        })
        .child(board)
}

pub(super) fn timeline(s: &State, c: &Colors, size: (f32, f32)) -> El {
    let width = (size.0 - 48.).min(1080.);
    let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
    let (window, window_name) =
        [(1800000, "Last 30m"), (3600000, "Last hour"), (86400000, "Last 24h")][s.insights.window_index];
    let list = lanes(s, now, window);
    let running = list.iter().filter(|l| l.running()).count();
    let mut tabs = row().padding(3.);
    for (name, tree) in [("Tree", true), ("Timeline", false)] {
        let tab = utility(if tree { "tree-tab" } else { "timeline-tab" }, name, c)
            .min_h(26.)
            .child(label(name, SECTION, c.text))
            .on_press(move |s: &mut State| s.insights.tree = tree);
        tabs = tabs.child(if tree == s.insights.tree { rail_selected(tab, c) } else { tab });
    }
    let header = row()
        .w_full()
        .h(56.)
        .px(14.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge)
        .child(glyph(&TREE, 16., blue(c)))
        .child(label("Agents", NAV, c.text))
        .child(el().size(6., 6.).radius(3.).fill(if running > 0 { blue(c) } else { c.muted }))
        .child(label(&format!("{running} running"), META, c.secondary))
        .children({
            let attention = list.iter().filter(|l| feed_rank(l.status) == 0).count();
            (attention > 0 && width > 640.).then(|| {
                row().px(7.).h(22.).items_center().radius(5.).fill(c.waiting.alpha(0.12)).child(label(
                    &format!("{attention} needs you"),
                    META,
                    Color { r: 0.98, g: 0.55, b: 0.16, a: 1. },
                ))
            })
        })
        .child(el().grow(1.))
        .child(
            utility("activity-demo", "Toggle demo activity", c)
                .child(label(
                    if s.preview_demo { "Exit demo" } else { "Demo" },
                    META,
                    if s.preview_demo { blue(c) } else { c.secondary },
                ))
                .on_press(|s: &mut State| {
                    s.preview_demo = !s.preview_demo;
                    s.finished_open = false;
                    s.preview_event = None;
                    s.preview_next = 0.;
                    s.preview_step = 0;
                    s.insights.demo_started = Some(s.insights.tick);

                    s.insights.window_index = if s.preview_demo { 0 } else { 2 };
                }),
        )
        .child(well(tabs, c, 10.))
        .child(
            utility("lane-window", "Change time range", c)
                .child(label(window_name, META, c.secondary))
                .on_press(|s: &mut State| s.insights.window_index = (s.insights.window_index + 1) % 3),
        )
        .child(
            utility("lane-close", "Close activity", c)
                .child(glyph(&crate::hugeicons::CANCEL, 15., c.secondary))
                .on_press(|s: &mut State| s.insights.timeline = false),
        );
    let body = if list.is_empty() {
        col().w_full().h(155.).center().gap(10.).child(mark(s, None, 30., c)).child(label(
            "No thread activity in this window",
            NAV,
            c.secondary,
        ))
    } else if s.insights.tree {
        tree(s, c, &list, width, now)
    } else {
        chart(s, c, &list, width - 36., now, window)
    };
    let content = if s.insights.tree && !list.is_empty() {
        col()
            .key(if s.preview_demo { "demo-board" } else { "live-board" })
            .transition(rune::Transition::none())
            .w_full()
            .h((size.1 - 130.).min(690.))
            .child(body)
            .child(
                row()
                    .w_full()
                    .h(38.)
                    .border_sides([1., 0., 0., 0.], c.edge_soft)
                    .items_center()
                    .px(16.)
                    .child(label("Drag to pan", META, c.secondary))
                    .child(el().grow(1.))
                    .child(
                        utility("tree-center", "Center tree", c)
                            .child(label("Center", META, c.secondary))
                            .on_press_tx(|s: &mut State, tx| {
                                tx.scroll_to("tree-canvas", s.insights.center.get(), 0.)
                            }),
                    ),
            )
    } else {
        col().w_full().min_h(0.).shrink().padding(18.).scroll(ScrollSpec { stick_bottom: false }).child(body)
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
        .on_background_press(|s: &mut State| s.insights.timeline = false)
        .child(panel)
}
