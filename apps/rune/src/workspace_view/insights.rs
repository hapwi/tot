use super::*;
use crate::{Host, startup_cache::StartupCache, worker_history::ForegroundRead};
use serde::{Deserialize, Serialize};

#[derive(Default, PartialEq)]
pub(crate) enum Panel {
    #[default]
    Home,
    Stats,
}

#[derive(Default)]
pub(crate) struct Sidebar {
    pub(crate) panel: Panel,
    limit: Option<String>,
    pub(crate) projects_open: bool,
    next_limits: f64,
    range: usize,
    read: ForegroundRead<Result<Usage, String>>,
    data: Option<Usage>,
    preview: Option<Chart>,
    scan_delay: f64,
    failed: bool,
    retried: bool,
    next: f64,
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
    models: Vec<Model>,
    #[serde(flatten)]
    chart: Chart,
}
#[derive(Deserialize, Serialize)]
struct Chart {
    tokens: u64,
    trend: Vec<Period>,
}
#[derive(Deserialize, Serialize)]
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

impl Usage {
    fn cache_chart(&self, cache: &StartupCache, env: &str) {
        if self.refreshing { return; }
        if !self.readable {
            cache.write_usage(env, None);
        } else if let Ok(bytes) = serde_json::to_vec(&self.ranges[1].chart) {
            cache.write_usage(env, Some(&bytes));
        }
    }
}

impl Sidebar {
    pub(crate) fn restore_usage(&mut self, cache: &StartupCache, env: &str) {
        self.preview = cache.read_usage(env)
            .and_then(|bytes| serde_json::from_slice::<Chart>(&bytes).ok())
            .filter(|chart| chart.trend.len() == 28);
    }

    pub(crate) fn refresh_after(&self, now: f64) -> Option<std::time::Duration> {
        (!self.read.is_pending() && self.next > now)
            .then(|| std::time::Duration::from_secs_f64(self.next - now))
    }

    fn receive(&mut self, result: Result<Usage, String>, now: f64) {
        self.failed = result.is_err();
        let scanning = matches!(&result, Ok(d) if d.refreshing && !d.readable);
        if !scanning {
            self.preview = None;
        }
        if let Ok(data) = result && (!scanning || self.data.is_none()) {
            self.data = Some(data);
        }
        let retry = self.failed && self.data.is_none() && !self.retried;
        self.retried |= retry;
        // Blood checks for a pending scan every 200 ms. Pick up short scans
        // promptly, backing off for a large history or a busy host.
        self.scan_delay = if scanning { (self.scan_delay * 2.).clamp(0.3, 6.) } else { 0. };
        self.next = now + if scanning { self.scan_delay }
            else if retry { 2. }
            else if self.data.as_ref().is_some_and(|d| d.refreshing) { 6. }
            else { 65. };
    }

    pub(crate) fn home(&self) -> bool {
        self.panel == Panel::Home
    }
    pub(super) fn open_usage(&mut self, surfaces: &mut desktop_surfaces::DesktopSurfacesState) {
        if self.panel != Panel::Stats {
            self.range = 1;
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
        cache: Option<(&StartupCache, &str)>,
    ) -> bool {
        if self.next_limits == 0. || (self.panel == Panel::Stats && now >= self.next_limits) {
            surfaces.load_rail_limits(false);
            self.next_limits = now + 60.;
        }
        let mut changed = false;
        if let Some(result) = self.read.take(|| Err(String::new())) {
            self.receive(result, now);
            changed = true;
        }
        if now >= self.next && !self.read.is_pending() {
            let host = host.clone();
            let cache = cache.map(|(cache, env)| (cache.clone(), env.to_owned()));
            self.read.request(move || {
                let usage = host.sidebar_usage()?;
                if let Some((cache, env)) = cache { usage.cache_chart(&cache, &env); }
                Ok(usage)
            }, wake);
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

fn token_chart(data: Option<&Chart>, c: &Colors, compact: bool) -> El {
    let height = if compact { 34. } else { 52. };
    let periods = data.map(|d| d.trend.as_slice()).unwrap_or_default();
    let peak = periods.iter().map(|p| p.tokens).max().unwrap_or(0).max(1) as f32;
    let mut chart = row().w_full().gap(2.).h(height);
    // A first-ever launch has no history. Keep the same keyed bars at their
    // baseline so they grow into the live chart without inventing any values.
    for i in 0..if data.is_none() { 28 } else { periods.len() } {
        let mut column = col().w(0.).grow(1.).h(height);
        let mut tokens = 0;
        if let Some(period) = periods.get(i) {
            tokens = period.tokens;
            let span = if period.day == period.until {
                period.day.clone()
            } else {
                format!("{} – {}", period.day, period.until)
            };
            column = column.help(format!("{span} · {} tokens", count(tokens)));
        }
        let bar = el().w_full()
            .h((tokens as f32 / peak * height).max(2.))
            .radius(3.)
            .fill(if tokens == 0 { c.edge } else { mint(c).alpha(0.72) })
            .key(format!("token-bar-{i}"))
            .hover_fill(mint(c))
            .frame_motion(RAIL_SLIDE);
        chart = chart.child(column.child(el().grow(1.)).child(bar));
    }
    chart
}

pub(super) const TOKEN_HEIGHT: f32 = 72.;

pub(super) fn token_summary(s: &State, c: &Colors) -> El {
    let compact = s.insights.home();
    const CONTROLS_HEIGHT: f32 = 45.;
    // Reveal the controls from above, keeping the gap to the moving total constant.
    let controls = col().key("usage-controls").w_full().h(if compact { 0. } else { CONTROLS_HEIGHT })
        .frame_motion(RAIL_SLIDE).clip_rounded(0.)
        .child(usage_header(c).offset(0., if compact { -CONTROLS_HEIGHT } else { 0. }).offset_motion(RAIL_SLIDE));
    let panel = col().key("sidebar-tokens").w_full()
        .h(if compact { TOKEN_HEIGHT } else { TOKEN_HEIGHT + 18. + CONTROLS_HEIGHT })
        .px(9.).py(6.).clip_rounded(0.).frame_motion(RAIL_SLIDE)
        .child(if compact { controls.inert().a11y_hidden() } else { controls });
    let index = if compact { 1 } else { s.insights.range };
    let chart = s.insights.data.as_ref().filter(|d| d.readable).map(|d| &d.ranges[index].chart)
        .or_else(|| s.insights.preview.as_ref().filter(|_| compact));
    if chart.is_none() {
        let unavailable = s.insights.failed || s.insights.data.as_ref().is_some_and(|d| !d.refreshing);
        if !compact {
            let status = if unavailable { "Token usage unavailable" } else { "Loading token usage…" };
            return panel.child(label(status, META, c.muted));
        }
        if unavailable { return panel; }
    }
    let header = row().key("token-total").mb(4.).frame_motion(RAIL_SLIDE).w_full().gap(3.).items_center()
        .child(label(&chart.map_or_else(|| "—".into(), |r| count(r.tokens)), NAV, c.text))
        .child(label("tokens", META, c.secondary))
        .child(el().grow(1.))
        .child(label(RANGES[index], META, c.muted));
    let chart = token_chart(chart, c, compact).key("token-chart").frame_motion(RAIL_SLIDE);
    panel.child(header).child(if compact {
        chart.role("button").focusable(true).press_on_return().cursor(Cursor::Pointer)
            .label("Open token usage")
            .on_press(|s: &mut State| s.insights.open_usage(&mut s.surfaces))
    } else { chart })
}

const RANGES: [&str; 3] = ["7 days", "28 days", "Lifetime"];

fn usage_header(c: &Colors) -> El {
    row()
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
        )
}

fn heatmap(data: &Usage, c: &Colors, wide: bool) -> El {
    let mut grid = row().w_full().gap(3.);
    let max = data.days.iter().map(|d| d.tokens).max().unwrap_or(0).max(1) as f32;
    for week in data.days.chunks(7) {
        let mut column = col().w(0.).grow(1.).gap(if wide { 3. } else { 2. });
        for day in week {
            let intensity = if day.tokens == 0 { 0. } else { 0.18 + 0.82 * (day.tokens as f32 / max).sqrt() };
            column = column.child(
                el().w_full().h(if wide { 8. } else { 6. }).radius(2.).fill(c.text.alpha(0.09).mix(mint(c), intensity)).help(format!(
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

pub(super) fn details(s: &State, c: &Colors, width: f32) -> El {
    let panel = col().w_full().grow(1.).min_h(0.);
    let loading = (s.insights.data.is_none() && !s.insights.failed)
        || (s.surfaces.usage.is_none() && s.surfaces.usage_load.is_pending())
        || (s.surfaces.providers_data.is_none() && s.surfaces.providers_load.is_pending());
    if loading && !s.insights.data.as_ref().is_some_and(|d| d.readable) {
        let mut placeholder = col().w_full().gap(10.);
        for height in [104., 258., 156.] {
            placeholder = placeholder.child(el().w_full().h(height).radius(12.).fill(c.text.alpha(0.045)));
        }
        return panel.child(placeholder.a11y_hidden());
    }
    let mut body = col()
        .key("usage-content")
        .w_full()
        .min_h(0.)
        .grow(1.)
        .gap(10.)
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
    for (i, name) in RANGES.into_iter().enumerate() {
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
    let wide = width >= 360.;
    let mut summary = col().w_full().padding(11.).gap(if wide { 9. } else { 7. })
        .child(well(ranges, c, 9.));
    if let (Some(first), Some(last)) = (range.chart.trend.first(), range.chart.trend.last()) {
        summary = summary.child(row().w_full().items_center()
            .child(label(&first.day, BADGE, c.muted))
            .child(el().grow(1.))
            .child(label(&last.until, BADGE, c.muted)));
    }
    if !range.models.is_empty() {
        summary = summary.child(el().w_full().h(1.).fill(c.edge_soft))
            .child(label("Top models", SECTION, c.secondary));
    }
    for m in &range.models {
        let fraction = (m.tokens as f32 / range.chart.tokens.max(1) as f32).min(1.);
        let bar = row().w(if wide { 100. } else { 42. }).h(5.).radius(3.).fill(c.text.alpha(0.08))
            .help(format!("{:.1}% of tokens", fraction * 100.))
            .child(el().w(0.).grow(fraction).h(5.).radius(3.).fill(mint(c)))
            .child(el().w(0.).grow(1. - fraction));
        summary = summary.child(row().w_full().items_center().gap(7.)
            .child(worker_model_line(s, Some(&m.provider), Some(&m.model), c))
            .child(el().grow(1.)).child(bar)
            .child(col().w(57.).items_end().child(label(&count(m.tokens), META, c.text))));
    }
    body = body.child(card(summary, c).key("token-breakdown").frame_motion(RAIL_MOTION));

    let mut history = col().w_full().padding(11.).gap(if wide { 10. } else { 7. })
        .help(format!("Lifetime usage across providers since {} · Includes cached tokens",
            d.first.as_deref().unwrap_or("first activity")))
        .child(row().w_full().items_center()
            .child(label("Activity", SECTION, c.text))
            .child(el().grow(1.))
            .child(label("Last 21 weeks", META, c.secondary)))
        .child(heatmap(d, c, wide))
        .child(el().w_full().h(1.).fill(c.edge_soft));
    let stats = [
        ("Streak", format!("{}d", d.streak)),
        ("Best", format!("{}d", d.best)),
        ("Active days", d.active.to_string()),
        ("Sessions", d.sessions.to_string()),
    ];
    for group in stats.chunks(if wide { 4 } else { 2 }) {
        history = history.child(row().w_full().gap(6.)
            .children(group.iter().map(|(name, value)| {
                if wide { metric(name, value, c) } else {
                    row().w(0.).grow(1.).items_center().gap(5.)
                        .child(label(name, META, c.secondary))
                        .child(label(value, META, c.text))
                }
            })));
    }
    body = body.child(card(history, c).key("usage-history").frame_motion(RAIL_MOTION));
    if s.insights.failed {
        body = body.child(label("Refresh failed · Showing last usage", META, c.waiting));
    } else if d.partial || d.refreshing {
        body = body.child(label(if d.refreshing { "Updating…" } else { "Partial usage data" }, META, c.waiting));
    }
    panel.child(body)
}

#[cfg(test)]
fn sample_usage() -> Usage {
    let range = |n| Range {
        models: vec![Model { model: "Test".into(), provider: "codex".into(), tokens: 123456 }],
        chart: Chart {
            tokens: 123456,
            trend: (1..=n).map(|i| Period {
                day: format!("2026-12-{i:02}"), until: format!("2026-12-{i:02}"), tokens: i * 13 % 31,
            }).collect(),
        },
    };
    Usage {
        days: (0..147).map(|i| Day { day: i.to_string(), tokens: i * 17 % 41 }).collect(),
        ranges: [range(7), range(28), range(28)],
        streak: 6, best: 40, active: 57, sessions: 882, first: None,
        readable: true, refreshing: false, partial: false,
    }
}

#[test]
fn cold_sidebar_usage_is_visible_before_the_first_scan_and_replaced_by_live_data() {
    use crate::tests::{find, state};
    use rune::{Env, Runtime};
    let root = std::env::temp_dir().join(format!("tot-chart-{}", uuid::Uuid::new_v4()));
    let cache = StartupCache::in_root(&root, "local");
    cache.write_catalog(r#"{"environmentId":"here","projectBots":[]}"#);
    sample_usage().cache_chart(&cache, "here");
    assert!(StartupCache::in_root(&root, "remote").read_usage("here").is_none());
    assert!(cache.read_usage("elsewhere").is_none());
    assert!(!String::from_utf8(cache.read_usage("here").unwrap()).unwrap().contains("models"));
    let mut s = state("http://127.0.0.1:1", false);
    s.restore_startup_cache(cache.clone());
    let mut rt = Runtime::new(s, crate::view, (1100., 740.), Env::new(true, 1.));
    let shows = |rt: &Runtime<State>, text: &str| rt.elements().iter()
        .any(|e| !e.exiting && e.text.as_deref() == Some(text));
    rt.frame(0.);
    assert!(shows(&rt, "123.46K") && find(&rt, "token-bar-27").is_some());
    assert!(rt.state.insights.data.is_none());
    let scanning = Usage { readable: false, refreshing: true, ..sample_usage() };
    scanning.cache_chart(&cache, "here");
    rt.update(|s, _| s.insights.receive(Ok(scanning), 1.));
    rt.frame(0.);
    assert!(shows(&rt, "123.46K") && cache.read_usage("here").is_some());
    assert!(rt.state.insights.refresh_after(1.).unwrap().as_secs_f64() < 1.);
    let mut fresh = sample_usage();
    fresh.ranges[1].chart.tokens = 700;
    rt.update(|s, _| s.insights.receive(Ok(fresh), 2.));
    rt.frame(0.);
    assert!(shows(&rt, "700") && rt.state.insights.preview.is_none());
    let missing = Usage { readable: false, ..sample_usage() };
    missing.cache_chart(&cache, "here");
    assert!(cache.read_usage("here").is_none());
    let mut empty = state("http://127.0.0.1:1", false);
    empty.restore_startup_cache(cache);
    let mut first = Runtime::new(empty, crate::view, (1100., 740.), Env::new(true, 1.));
    first.frame(0.);
    assert!(shows(&first, "—") && !shows(&first, "123.46K"));
    assert_eq!(find(&first, "token-chart"), find(&rt, "token-chart"));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn sidebar_usage_slides_from_chart_and_back() {
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Runtime};
    let mut s = state("http://127.0.0.1:1", false);
    s.insights.data = Some(sample_usage());
    let mut rt = Runtime::new(s, crate::view, (1100., 740.), Env::new(true, 1.));
    settle(&mut rt);
    let mut output = std::env::var_os("TOT_SURFACE_SNAPSHOTS").map(|dir| {
        let gpu = rune::Gpu::headless();
        let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        let target = rune::render::Offscreen::new(&gpu.device, 1100, 740);
        (std::path::PathBuf::from(dir), gpu, renderer, target)
    });
    let bars = |rt: &Runtime<State>| {
        let elements = rt.elements();
        std::array::from_fn::<_, 28, _>(|i| {
            let key = format!("token-bar-{i}");
            elements.iter().find(|e| e.key.as_deref() == Some(&key)).unwrap().rect
        })
    };
    let compact = bars(&rt);
    let mut previous = compact;
    let footer = find(&rt, "usage").unwrap();
    let home = find(&rt, "main").unwrap();
    let [x, y, w, h] = find(&rt, "sidebar-tokens").unwrap();
    rt.pointer_down(x + w / 2., y + h - 20.);
    rt.pointer_up(x + w / 2., y + h - 20.);
    rt.frame(0.);
    for (action, key, direction) in [("open", "rail-usage", -1.), ("close", "rail-home", 1.)] {
        if action == "close" { press(&mut rt, "usage-back"); }
        assert!(find(&rt, key).is_some());
        for i in 0..=18 {
            if i > 0 { rt.frame(1. / 60.); }
            assert_eq!(find(&rt, "usage").unwrap(), footer);
            assert_eq!(find(&rt, "main").unwrap(), home);
            let current = bars(&rt);
            for (bar, last) in current.iter().zip(previous) {
                if i == 0 {
                    assert!((bar[1] - last[1]).abs() < 1., "{action} jumped on entry");
                } else {
                    assert!((bar[1] - last[1]) * direction > 0., "{action} reversed at frame {i}");
                }
                assert!(bar[1] >= home[1] + home[3] && bar[1] + bar[3] <= footer[1]);
            }
            let total = find(&rt, "token-total").unwrap();
            let controls = find(&rt, "usage-controls").unwrap();
            assert!(controls[1] + controls[3] <= total[1] + 1.);
            if action == "open" && i == 9 {
                let details = find(&rt, "usage-content").unwrap();
                assert!(details[1] >= current[0][1] + current[0][3] && details[1] < footer[1] - 100.);
            }
            previous = current;
            println!("{action} frame {i:02} {current:?}");
            if let Some((dir, gpu, renderer, target)) = &mut output {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, &mut rt);
                rune::render::write_png(&dir.join(format!("{action}-{i:02}.png")), 1100, 740, &target.read(&gpu.device)).unwrap();
            }
        }
        if action == "open" {
            assert!(previous[0][3] > compact[0][3]);
        } else {
            assert_eq!(previous, compact);
        }
    }
}
