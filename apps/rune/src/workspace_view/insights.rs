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
    range: usize,
    tree: bool,
    window_index: usize,
    folded: std::collections::HashSet<String>,
    expanded: std::collections::HashSet<String>,
    page: usize,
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
    pub(crate) fn poll(&mut self, host: &Host, now: f64, wake: Option<rune::Waker>) -> bool {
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
    s.insights.page = 0;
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
    let mut body =
        col().w_full().min_h(0.).grow(1.).gap(12.).pt(10.).scroll(ScrollSpec { stick_bottom: false }).child(
            utility("usage-back", "Back to activity", c)
                .items_center()
                .child(glyph(&crate::hugeicons::ARROW_LEFT, 16., c.text))
                .child(label("AI usage", NAV, c.text))
                .on_press(|s: &mut State| s.insights.panel = Panel::Home),
        );
    body = body.child(
        utility("usage-limits", "Provider limits", c)
            .w_full()
            .on_press(|s: &mut State| s.open_surface(DesktopSurface::Usage))
            .child(label("Provider limits", NAV_ITEM, c.secondary).grow(1.))
            .child(glyph(&icons::CHEVRON_RIGHT, 12., c.secondary)),
    );
    let Some(d) = s.insights.data.as_ref().filter(|d| d.readable) else {
        return body.child(usage_state(s, c));
    };
    body = body.child(card(
        col()
            .w_full()
            .gap(10.)
            .padding(12.)
            .child(label("Last 21 weeks", SECTION, c.secondary))
            .child(heatmap(d, c)),
        c,
    ));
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
    models = models.child(chart).child(label("Top models", SECTION, c.secondary));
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
    let amber = Color { r: 0.90, g: 0.65, b: 0.32, a: 1. };
    let mut strip = row().w_full().gap(4.);
    for day in d.days.iter().skip(d.days.len().saturating_sub(21)) {
        strip = strip.child(
            el().w(0.)
                .grow(1.)
                .h(18.)
                .radius(3.)
                .fill(if day.tokens > 0 { amber } else { c.text.alpha(0.09) })
                .help(day.day.clone()),
        );
    }
    body = body
        .child(card(models, c))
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
                .child(strip)
                .child(label("Last 21 days", META, c.secondary)),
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
    body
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
        if feed_rank(self.status) == 0 {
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
    let left = 162.;
    let plot = width - left;
    let mut axis = row().w(width).h(30.).items_center().pl(left);
    for i in (1..=6).rev() {
        let tick =
            if window >= 86400000 { format!("−{}h", i * 4) } else { format!("−{}m", i * window / 360000) };
        axis = axis.child(label(&tick, CODE_META, c.muted).w(plot / 6.));
    }
    axis = axis.child(
        row()
            .px(6.)
            .h(17.)
            .radius(4.)
            .items_center()
            .fill(blue(c).alpha(0.12))
            .child(label("now", META, blue(c)))
            .absolute(width - 36., 5.),
    );
    let mut body = col().w(width).child(axis);
    for lane in list {
        let mut line = row()
            .w(width)
            .h(58.)
            .items_center()
            .gap(8.)
            .radius(7.)
            .hover_fill(c.hover)
            .child(project_mark(s, lane.id, lane.project, 22., c))
            .child(
                col()
                    .w(left - 40.)
                    .gap(3.)
                    .child(label(lane.project, NAV, c.text).max_lines(1))
                    .child(worker_model_line(s, lane.driver, lane.model, c)),
            );
        for i in 0..6 {
            line = line.child(
                el().size(1., 58.)
                    .border_sides([0., 0., 0., 1.], c.edge_top)
                    .border_dash(2., 3.)
                    .absolute(left + plot * i as f32 / 6., 0.),
            );
        }
        let x = |time: u64| plot * (1. - (now.saturating_sub(time) as f32 / window as f32).min(1.));
        let right = x(lane.end.unwrap_or(now));
        let start = lane.start.map(x).unwrap_or(right);
        let w = (right - start).max(4.);
        let pos = (right - w).max(0.);
        let tint = if lane.running() || feed_rank(lane.status) == 0 { lane.tint(c) } else { c.secondary };
        line = line.child(
            el().absolute(left + pos, 13.)
                .size(w, 32.)
                .radius(6.)
                .fill(if lane.running() && c.dark {
                    Color { r: 0.009, g: 0.034, b: 0.086, a: 1. }
                } else {
                    tint.alpha(0.10)
                })
                .border_sides([0., 2., 0., 0.], tint.alpha(0.7))
                .frame_motion(RAIL_MOTION),
        );
        let (offset, space) = if w >= 130. {
            (pos + 7., w - 12.)
        } else if pos > plot - right {
            ((pos - 270.).max(0.), (pos - 5.).min(265.))
        } else {
            (right + 6., plot - right - 8.)
        };
        line = line.child(
            row()
                .absolute(left + offset, 13.)
                .w(space.max(1.))
                .h(32.)
                .gap(5.)
                .items_center()
                .child(feed_icon(s, c, lane.status, false))
                .child(
                    label(&lane.title, SECTION, if lane.running() { tint } else { c.text })
                        .min_w(0.)
                        .grow(1.)
                        .max_lines(1),
                )
                .child(label(&lane.elapsed(now), CODE_META, c.secondary)),
        );
        body = body.child(lane.action(line));
    }
    body
}

fn tree(s: &State, c: &Colors, list: &[Lane], width: f32, now: u64) -> El {
    let mut groups = Vec::new();
    for lane in list {
        let key = (lane.id, lane.project);
        if !groups.contains(&key) {
            groups.push(key);
        }
    }
    let n = if width >= 640. { 3 } else { 2 };
    let pages = groups.len().div_ceil(n);
    let page = s.insights.page.min(pages.saturating_sub(1));
    let visible = &groups[page * n..groups.len().min((page + 1) * n)];
    let w = ((width + 12.) / n as f32 - 12.).min(260.);
    let ink = blue(c).alpha(0.75);
    let mut root = row().w(width).h(54.).justify_center().items_center().child(card(
        row()
            .w(w)
            .h(52.)
            .px(12.)
            .items_center()
            .gap(8.)
            .child(mark(s, None, 22., c))
            .child(label(crate::main_chat_name(), NAV, c.text))
            .child(el().grow(1.))
            .child(label(&format!("{} projects", groups.len()), META, c.secondary)),
        c,
    ));
    if pages > 1 {
        root = root.child(
            utility("tree-page", "Next projects", c)
                .absolute(width - 88., 10.)
                .child(label(&format!("{} / {}", page + 1, pages), META, c.secondary))
                .child(glyph(&icons::CHEVRON_RIGHT, 12., c.secondary))
                .on_press(move |s: &mut State| s.insights.page = (page + 1) % pages),
        );
    }
    let span = (visible.len().saturating_sub(1)) as f32 * (w + 12.);
    let mut bridge =
        el().w(width).h(34.).clip_rounded(0.).child(el().absolute(width / 2., 0.).size(1.5, 18.).fill(ink));
    if span > 0. {
        bridge = bridge.child(
            el().absolute((width - span) / 2., 17.)
                .size(span + 1., 35.)
                .radius(9.)
                .border_sides([1.5, 1.5, 0., 1.5], ink),
        );
    }
    if visible.len() % 2 == 1 {
        bridge = bridge.child(el().absolute(width / 2., 17.).size(1.5, 17.).fill(ink));
    }
    let dot = || el().size(7., 7.).radius(4.).border(1.5, blue(c)).fill(c.panel);
    bridge = bridge.child(dot().absolute(width / 2. - 3., 0.));
    let mut branches = row().w(width).gap(12.).justify_center();
    const CURL: rune::Icon = rune::Icon {
        name: "lane-curl",
        view: 20.,
        body: r#"<path d="M2 0V10Q2 18 10 18H20" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
    };
    for &(id, project) in visible {
        let key = if id.is_empty() { project } else { id }.to_owned();
        let folded = s.insights.folded.contains(&key);
        let children: Vec<_> = list.iter().filter(|l| (l.id, l.project) == (id, project)).collect();

        let lead = children.iter().min_by_key(|l| feed_rank(l.status)).unwrap();
        let header = card(row().w_full().h(62.).gap(8.).items_center().px(10.), c)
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
            .child(project_mark(s, id, project, 22., c))
            .child(col().grow(1.).min_w(0.).gap(3.).child(label(project, NAV, c.text).max_lines(1)).child(label(
                &format!("{} thread{}", children.len(), if children.len() == 1 { "" } else { "s" }),
                META,
                c.secondary,
            )))
            .child(lead.badge(c))
            .child(glyph(if folded { &icons::CHEVRON_RIGHT } else { &icons::CHEVRON_DOWN }, 12., c.secondary));
        let mut branch = col()
            .key(format!("branch-{id}-{project}"))
            .w(w)
            .frame_motion(RAIL_MOTION)
            .transition(rune::Transition::offset(0., 6.).combined(rune::Transition::opacity()))
            .child(header);
        if !folded {
            let group_key = if id.is_empty() { project } else { id }.to_owned();
            let all = s.insights.expanded.contains(&group_key);
            let limit = if all { children.len() } else { children.len().min(3) };
            for (index, lane) in children.iter().take(limit).enumerate() {
                let preview = lane.preview.filter(|t| !t.is_empty() && *t != lane.title);
                let mut item = col()
                    .w(w - 29.)
                    .h(100.)
                    .padding(10.)
                    .gap(5.)
                    .radius(10.)
                    .border(1., c.edge_top)
                    .fill(c.panel.mix(c.active, 0.14))
                    .hover_fill(c.active)
                    .child(
                        row()
                            .w_full()
                            .items_center()
                            .gap(5.)
                            .child(worker_model_line(s, lane.driver, lane.model, c))
                            .child(el().grow(1.))
                            .child(lane.badge(c)),
                    )
                    .child(
                        label(&lane.title, NAV, c.text).max_lines(if preview.is_some() { 1 } else { 2 }).w_full(),
                    );
                if let Some(text) = preview {
                    item = item.child(label(text, META, c.secondary).max_lines(1).w_full());
                }
                item = item.child(el().grow(1.)).child(
                    row()
                        .w_full()
                        .items_center()
                        .gap(6.)
                        .child(label(&lane.elapsed(now), CODE_META, c.secondary))
                        .child(el().grow(1.))
                        .child(glyph(&icons::CHEVRON_RIGHT, 10., c.muted)),
                );
                let mut link = el()
                    .size(29., 112.)
                    .child(el().absolute(11., 0.).size(1.5, 38.).fill(ink))
                    .child(glyph(&CURL, 20., ink).absolute(9.75, 38.));
                if index == 0 {
                    link = link.child(dot().absolute(8., -3.));
                }
                if index + 1 < limit {
                    link = link.child(el().absolute(11., 38.).size(1.5, 74.).fill(ink));
                }
                branch = branch.child(lane.action(row().w_full().h(112.).child(link).child(item.mt(12.))));
            }
            if children.len() > 3 {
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
    col().w_full().pt(10.).child(root).child(bridge).child(branches).pb(12.)
}

pub(super) fn timeline(s: &State, c: &Colors, size: (f32, f32)) -> El {
    let width = (size.0 - 48.).min(890.);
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
                    s.insights.page = 0;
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
        tree(s, c, &list, width - 36., now)
    } else {
        chart(s, c, &list, width - 36., now, window)
    };
    let panel = floating_surface(
        col().key("activity-window").w(width).max_h(size.1 - 60.).child(header).child(
            col().w_full().min_h(0.).shrink().padding(18.).scroll(ScrollSpec { stick_bottom: false }).child(body),
        ),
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
