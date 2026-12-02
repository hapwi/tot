use super::{Page, State};
use crate::{
    host::{Channel, Worker},
    icons, provider_icons,
};
use rune::{Color, Cx, El, ScrollSpec, Shadow, TextStyle, col, el, icon, row, text, text_input};

const BRAND: TextStyle = TextStyle::new(15., 600.).lh(20.);
const PAGE_TITLE: TextStyle = TextStyle::new(15., 600.).lh(20.);
const TITLE: TextStyle = TextStyle::new(14., 600.).lh(19.);
const BODY: TextStyle = TextStyle::new(14., 400.).lh(22.5);
const BUBBLE_BODY: TextStyle = TextStyle::new(14., 400.).lh(21.);
const NAV: TextStyle = TextStyle::new(13., 500.).lh(18.);
const NAV_ITEM: TextStyle = TextStyle::new(13., 400.).lh(18.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const SECTION: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const CODE_META: TextStyle = TextStyle::new(11., 400.).lh(15.).mono();

/// Outer gap between the window chrome and the inset panels.
const INSET: f32 = 8.;
const PHONE_INSET: f32 = 6.;
const PANEL_RADIUS: f32 = 12.;

struct Colors {
    dark: bool,
    /// Window chrome behind the rail and the inset panels.
    chrome: Color,
    /// Inset panel surface.
    panel: Color,
    /// Grouped rows and code blocks inside a panel.
    card: Color,
    search: Color,
    composer: Color,
    raised: Color,
    active: Color,
    hover: Color,
    pill: Color,
    edge: Color,
    /// Lit top edge of panels and raised surfaces.
    edge_top: Color,
    edge_soft: Color,
    shine: Color,
    mark_edge: Color,
    text: Color,
    prose: Color,
    secondary: Color,
    muted: Color,
    working: Color,
    working_bg: Color,
    paused: Color,
    paused_bg: Color,
    waiting: Color,
    waiting_bg: Color,
    action: Color,
    action_top: Color,
    on_action: Color,
    shadow: Color,
    /// Recessed wells: grouped rows, trays and return controls sunk into their surface.
    well: Color,
    well_hover: Color,
    /// Shaded upper edge of a well.
    well_top: Color,
    /// Faint lit lower rim of a well.
    well_rim: Color,
    well_shade: Color,
    well_side: Color,
}

impl Colors {
    fn new(dark: bool) -> Self {
        let pick = |light, deep| rune::color::hex(if dark { deep } else { light }).unwrap();
        let white = rune::color::hex("#FFFFFF").unwrap();
        let black = rune::color::hex("#000000").unwrap();
        Self {
            dark,
            chrome: pick("#EDEDEA", "#0B0B0C"),
            panel: pick("#FCFCFB", "#141415"),
            card: pick("#F4F4F2", "#1A1A1C"),
            search: pick("#E4E4E0", "#151517"),
            composer: pick("#FFFFFF", "#19191B"),
            raised: pick("#EFEFEC", "#222225"),
            active: pick("#FFFFFF", "#1C1C1F"),
            hover: pick("#E5E5E1", "#18181A"),
            pill: pick("#EAEAE6", "#232326"),
            edge: pick("#DEDDD8", "#242427"),
            edge_top: pick("#E8E7E3", "#333337"),
            edge_soft: pick("#ECEBE7", "#1F1F22"),
            shine: if dark {
                white.alpha(0.035)
            } else {
                white.alpha(0.7)
            },
            mark_edge: if dark {
                white.alpha(0.09)
            } else {
                black.alpha(0.08)
            },
            text: pick("#18181B", "#F2F2F4"),
            prose: pick("#2A2A2F", "#D8D8DC"),
            secondary: pick("#5B5B63", "#A3A3A8"),
            muted: pick("#8A8A91", "#76767C"),
            working: pick("#1C805F", "#5CC79E"),
            working_bg: pick("#E3F3EC", "#14251F"),
            paused: pick("#946016", "#E1B35E"),
            paused_bg: pick("#F8EEDD", "#252015"),
            waiting: pick("#B42DBA", "#E956EE"),
            waiting_bg: pick("#F8E6F9", "#2A1530"),
            action: pick("#B42DBA", "#E956EE"),
            action_top: pick("#C543CB", "#F07DF4"),
            on_action: pick("#FFFFFF", "#160A17"),
            shadow: if dark {
                black.alpha(0.42)
            } else {
                black.alpha(0.07)
            },
            well: pick("#E8E8E4", "#09090A"),
            well_hover: pick("#DDDDD8", "#141416"),
            well_top: pick("#D2D1CB", "#030304"),
            well_rim: pick("#FFFFFF", "#26262A"),
            well_shade: black.alpha(if dark { 0.62 } else { 0.11 }),
            well_side: black.alpha(if dark { 0.36 } else { 0.05 }),
        }
    }

    fn status(&self, value: &str) -> Color {
        match value {
            "Working" | "Finished" => self.working,
            "Paused" => self.paused,
            "Needs your response" | "Approval needed" => self.waiting,
            _ => self.muted,
        }
    }

    fn status_bg(&self, value: &str) -> Color {
        match value {
            "Working" => self.working_bg,
            "Paused" => self.paused_bg,
            "Needs your response" | "Approval needed" => self.waiting_bg,
            _ => self.pill,
        }
    }

    fn needs_attention(value: &str) -> bool {
        matches!(value, "Needs your response" | "Approval needed")
    }
}

fn label(t: &str, font: TextStyle, color: Color) -> El {
    text(t.to_owned()).font(font).color(color)
}

fn glyph(i: &'static rune::Icon, size: f32, color: Color) -> El {
    icon(i, size).color(color)
}

fn status_glyph(status: &str, size: f32, c: &Colors) -> El {
    let shape = match status {
        "Working" => &icons::STATUS_WORKING,
        "Paused" => &icons::STATUS_PAUSED,
        "Needs your response" | "Approval needed" | "Waiting" => &icons::STATUS_WAITING,
        "Queued" | "Starting" => &icons::STATUS_QUEUED,
        "Finished" => &icons::STATUS_DONE,
        "Stopped" => &icons::STATUS_STOPPED,
        "Failed" => &icons::STATUS_FAILED,
        _ => &icons::STATUS_IDLE,
    };
    glyph(shape, size, c.status(status))
}

/// The lit, inset surface every main pane sits on.
fn surface(node: El, c: &Colors, radius: f32) -> El {
    node.fill(c.panel)
        .radius(radius)
        .continuous_corners()
        .clip_rounded(radius)
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(1., 3., c.shadow)
}

fn status_pill(status: &str, c: &Colors) -> El {
    let urgent = Colors::needs_attention(status);
    let (bg, fg) = if urgent {
        (c.waiting, c.on_action)
    } else {
        (c.status_bg(status), c.status(status))
    };
    let mut pill = row()
        .h(20.)
        .px(7.)
        .gap(5.)
        .items_center()
        .radius(6.)
        .continuous_corners()
        .fill(bg);
    if !urgent {
        pill = pill.child(el().size(5., 5.).radius(3.).fill(fg));
    }
    pill.child(label(status, BADGE, fg))
}

fn role_pill(text_value: &str, c: &Colors) -> El {
    row()
        .h(18.)
        .px(6.)
        .items_center()
        .radius(5.)
        .continuous_corners()
        .fill(c.pill)
        .child(label(text_value, BADGE, c.secondary))
}

fn count_badge(count: usize, urgent: bool, c: &Colors) -> El {
    let (bg, fg) = if urgent {
        (c.waiting, c.on_action)
    } else {
        (c.pill, c.secondary)
    };
    el().min_w(18.)
        .h(18.)
        .px(5.)
        .center()
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .child(label(&count.to_string(), BADGE, fg))
}

fn mark(s: &State, c: Option<&Channel>, size: f32, colors: &Colors) -> El {
    let is_orb = c.is_none_or(|ch| ch.self_source);
    let icon_pixels = if is_orb {
        Some(&s.orb)
    } else {
        c.and_then(|ch| ch.project_id.as_ref())
            .and_then(|id| s.marks.get(id))
            .and_then(Option::as_ref)
            .map(|i| i.pixels())
    };
    let radius = (size * 0.27).clamp(4.5, 8.5);
    if let Some(pixels) = icon_pixels {
        if is_orb {
            return el()
                .size(size, size)
                .pixels_fit(pixels, rune::SurfaceFit::Fit);
        }
        return el()
            .size(size, size)
            .radius(radius)
            .continuous_corners()
            .clip_rounded(radius)
            .border(1., colors.mark_edge)
            .pixels_fit(pixels, rune::SurfaceFit::Fit);
    }
    let name = c.map(|ch| ch.name.as_str()).unwrap_or("");
    let initials: String = name
        .split(|ch: char| !ch.is_alphanumeric())
        .filter_map(|part| part.chars().next())
        .take(2)
        .flat_map(char::to_uppercase)
        .collect();
    // Keep projects recognizable when their host has no custom artwork.
    let palettes = if colors.dark {
        [
            ("#3D2F45", "#E8C6EE"),
            ("#283C40", "#BBE3DD"),
            ("#41352A", "#F0D2AE"),
            ("#2F354A", "#CDD8FF"),
        ]
    } else {
        [
            ("#EDE0F2", "#5A3366"),
            ("#DCEEEB", "#225459"),
            ("#F3E7D8", "#6B4721"),
            ("#E1E6F7", "#2E3B66"),
        ]
    };
    let index = name
        .bytes()
        .fold(0usize, |n, b| n.wrapping_mul(31).wrapping_add(b as usize));
    let (base, ink) = palettes[index % palettes.len()];
    let font = TextStyle::new((size * 0.42).clamp(8.5, 13.), 600.).lh(size);
    el().size(size, size)
        .center()
        .radius(radius)
        .continuous_corners()
        .fill(rune::color::hex(base).unwrap())
        .border(1., colors.mark_edge)
        .child(label(
            &initials,
            font,
            rune::color::hex(ink).unwrap_or(colors.text),
        ))
}

/// Lit selection used on the chrome rail and inside panels.
/// Selection on the window chrome: a quiet lifted row, lighter than an inset panel's edge.
fn rail_selected(node: El, c: &Colors) -> El {
    if c.dark {
        node.fill(c.active)
            .border_gradient(1., c.edge_top, c.edge)
            .shadow(1., 3., c.shadow.alpha(0.55))
    } else {
        node.fill(c.active)
            .border_gradient(1., c.edge_soft, c.edge)
            .shadow(1., 3., c.shadow.alpha(0.9))
    }
}

fn selected_fill(node: El, c: &Colors) -> El {
    if c.dark {
        node.fill(c.active)
            .border_gradient(1., c.edge_top, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.3))
    } else {
        node.fill(c.active)
            .border_gradient(1., c.edge_soft, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.03))
    }
}

/// A compact lit capsule inside a full-height hit target.
fn capsule(target: El, face: El, c: &Colors) -> El {
    target.child(
        face.h(28.)
            .px(9.)
            .gap(6.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(c.card)
            .border_gradient(1., c.edge_top, c.edge),
    )
}

/// A compact return control sunk into its panel: a dark inner well with a deeper top and side
/// edge and a faint lit lower rim, inside a full-height hit target.
fn recessed(target: El, face: El, c: &Colors) -> El {
    target.child(
        well(face, c, 9.)
            .h(28.)
            .pl(7.)
            .pr(10.)
            .gap(5.)
            .items_center()
            .hover_fill(c.well_hover),
    )
}

/// The shared recessed surface: a darker inner well whose top and sides fall into shadow,
/// closed by a faint lit lower rim.
fn well(node: El, c: &Colors, radius: f32) -> El {
    node.fill(c.well)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow {
            x: 0.,
            y: 1.5,
            blur: 3.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.,
            y: 0.,
            blur: 2.,
            spread: 0.,
            color: c.well_side,
            inset: true,
        })
}

fn button(page: Page, s: &State, c: &Colors, name: String) -> El {
    let key = match &page {
        Page::Main => "main".to_owned(),
        Page::Project(id) => format!("project/{id}"),
        Page::Worker { thread, .. } => format!("worker/{thread}"),
    };
    let selected = !s.in_flight && page == s.page;
    let button = row()
        .key(key)
        .w_full()
        .min_h(44.)
        .gap(10.)
        .px(8.)
        .py(6.)
        .items_center()
        .role("button")
        .label(name)
        .focusable(true)
        .radius(8.)
        .continuous_corners()
        .hover_fill(if selected { c.active } else { c.hover })
        .on_press(move |s: &mut State| s.open(page.clone()));
    if selected {
        rail_selected(button, c)
    } else {
        button
    }
}

/// The T3 driver key for a recorded driver kind ("claude" is an older spelling).
fn driver_key(kind: &str) -> &str {
    match kind {
        "claude" | "Claude" => "claudeAgent",
        "Codex" => "codex",
        other => other,
    }
}

fn driver_label(kind: &str) -> &str {
    match driver_key(kind) {
        "codex" => "Codex",
        "claudeAgent" => "Claude",
        "grok" => "Grok",
        "cursor" => "Cursor",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        "muse" => "Muse",
        "antigravity" => "Antigravity",
        other => other,
    }
}

/// The provider's official mark, or a neutral initial (or "?") when Tot has none for it.
fn provider_mark(s: &State, kind: Option<&str>, size: f32, c: &Colors) -> El {
    let key = kind.map(driver_key);
    if key == Some("antigravity") {
        return el()
            .size(size, size)
            .pixels_fit(&s.antigravity, rune::SurfaceFit::Fit);
    }
    if let Some((mark, tinted)) = key.and_then(provider_icons::mark) {
        let node = icon(mark, size);
        return if tinted { node.color(c.text) } else { node };
    }
    let initial = kind
        .and_then(|k| k.chars().find(|ch| ch.is_alphanumeric()))
        .map_or("?".to_string(), |ch| ch.to_uppercase().collect());
    el().size(size, size)
        .radius(size / 2.)
        .fill(c.pill)
        .border(1., c.edge)
        .center()
        .child(label(&initial, TextStyle::new((size * 0.58).round(), 600.).lh(size), c.secondary))
}

/// Compact identity shared by the team list, In flight, and the worker header.
fn agent_line(s: &State, worker: &Worker, c: &Colors) -> El {
    let kind = worker.run.driver_kind.as_deref().filter(|k| !k.is_empty());
    let mut line = row().shrink().min_w(0.).gap(6.).items_center()
        .child(provider_mark(s, kind, 14., c));
    let model = worker_model_label(worker);
    if !model.is_empty() {
        line = line.child(label(&model, META, c.secondary).min_w(0.).shrink().max_lines(1));
    }
    if let Some(timing) = &worker.run.timing {
        let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
        line = line.child(label(&timing.elapsed(now), CODE_META, c.muted));
    }
    line
}

/// Remove the provider prefix from familiar Claude model IDs. Keep other models identifiable.
fn worker_model_label(worker: &Worker) -> String {
    let Some(model) = worker.run.model.as_deref().map(str::trim).filter(|m| !m.is_empty()) else {
        return String::new();
    };
    if let Some(name) = model.strip_prefix("Claude ") {
        return name.to_owned();
    }
    if let Some(rest) = model.strip_prefix("claude-")
        && let Some((family, version)) = rest.split_once('-')
        && let Some(name) = match family {
            "opus" => Some("Opus"), "sonnet" => Some("Sonnet"), "haiku" => Some("Haiku"), _ => None,
        }
        && version.split('-').all(|part| !part.is_empty() && part.len() <= 2 && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return format!("{name} {}", version.replace('-', "."));
    }
    model.to_owned()
}

fn worker_button(
    s: &State,
    project: &Channel,
    worker: &Worker,
    status: &str,
    c: &Colors,
    narrow: bool,
) -> El {
    let title = worker.task_title();
    let role = worker.role();
    let provider = worker
        .run
        .driver_kind
        .as_deref()
        .filter(|k| !k.is_empty())
        .map_or("Unknown provider", driver_label);
    let mut description = vec![title.clone(), status.to_string()];
    if let Some(role) = &role {
        description.push(role.clone());
    }
    description.push(provider.to_string());
    if let Some(model) = worker.run.model.as_deref().filter(|m| !m.is_empty()) {
        description.push(model.to_string());
    }

    let urgent = Colors::needs_attention(status);
    let mut meta = row().w_full().gap(6.).items_center().child(agent_line(s, worker, c));
    if let Some(role) = &role
        && !narrow
    {
        meta = meta.child(el().grow(1.)).child(role_pill(role, c));
    }

    let page = Page::Worker {
        project: project.id.clone(),
        thread: worker.thread_id.clone(),
    };
    let selected = !s.in_flight && page == s.page;
    let mut node = row()
        .key(format!("worker/{}", worker.thread_id))
        .w_full()
        .min_h(if narrow { 56. } else { 50. })
        .pl(10.)
        .pr(10.)
        .py(7.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(description.join(" · "))
        .focusable(true)
        .hover_fill(c.hover)
        .on_press(move |s: &mut State| s.open(page.clone()))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(3.)
                .items_start()
                .child(label(&title, LABEL, c.text).w_full().max_lines(2))
                .child(meta),
        );
    if urgent {
        node = node.child(status_pill(status, c));
    } else {
        node = node.child(status_glyph(status, 15., c));
    }
    if selected {
        node = selected_fill(node, c);
    }
    node
}

fn navigation(s: &State, c: &Colors, width: f32, narrow: bool) -> El {
    let row_h = if narrow { 44. } else { 32. };
    let mut nav = col()
        .key("channels")
        .w(width)
        .h_full()
        .px(if narrow { 4. } else { 10. })
        .pt(if narrow { 6. } else { 4. });

    nav = nav.child(
        row()
            .w_full()
            .min_h(if narrow { 48. } else { 42. })
            .px(8.)
            .gap(9.)
            .items_center()
            .child(mark(s, None, 22., c))
            .child(label("Tot", BRAND, c.text)),
    );
    let mut primary = col().w_full().gap(1.).pt(4.);
    if !s.embedded {
        let home = if s.desktop_navigation {
            utility("main-chat", "Main chat", c)
        } else {
            button(Page::Main, s, c, "Main chat".into())
        };
        let home_selected = !s.desktop_navigation && !s.in_flight && s.page == Page::Main;
        primary = primary.child(
            home.min_h(row_h)
                .py(4.)
                .child(el().size(18., 18.).center().child(glyph(
                    &icons::CHAT,
                    15.,
                    if home_selected { c.text } else { c.secondary },
                )))
                .child(label(
                    "Main chat",
                    if home_selected { NAV } else { NAV_ITEM },
                    if home_selected { c.text } else { c.secondary },
                )),
        );
    }

    let mut task_count = 0usize;
    let mut any_attention = false;
    let mut any_working = false;
    for p in &s.catalog.project_bots {
        if p.activity().is_some_and(Colors::needs_attention) {
            any_attention = true;
        }
        if p.working {
            any_working = true;
        }
        for w in &p.workers {
            if let Some(st) = w.run.activity() {
                task_count += 1;
                if Colors::needs_attention(st) {
                    any_attention = true;
                } else if st == "Working" {
                    any_working = true;
                }
            }
        }
    }

    let flight_icon_color = if any_attention {
        c.waiting
    } else if any_working {
        c.working
    } else if s.in_flight {
        c.text
    } else {
        c.secondary
    };
    let mut flight = row()
        .w_full()
        .min_h(row_h)
        .px(8.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .hover_fill(if s.in_flight { c.active } else { c.hover })
        .key("open-flight")
        .role("button")
        .label("Open work in flight")
        .focusable(true)
        .on_press(|s: &mut State| {
            s.in_flight = true;
            s.show_team = false;
            s.sidebar = false;
        })
        .child(
            el().size(18., 18.)
                .center()
                .child(glyph(&icons::IN_FLIGHT, 14., flight_icon_color)),
        )
        .child(
            label(
                "In flight",
                if s.in_flight { NAV } else { NAV_ITEM },
                if s.in_flight { c.text } else { c.secondary },
            )
            .grow(1.),
        );
    if task_count > 0 {
        flight = flight.child(count_badge(task_count, any_attention, c));
    }
    if s.in_flight {
        flight = rail_selected(flight, c);
    }
    primary = primary.child(flight);
    if s.desktop_navigation {
        primary = primary.child(
            utility("work-area", "Work area", c)
                .min_h(row_h)
                .child(el().size(18., 18.).center().child(glyph(
                    &icons::WORK_AREA,
                    15.,
                    c.secondary,
                )))
                .child(label("Work area", NAV_ITEM, c.secondary)),
        );
    }
    nav = nav.child(primary);

    let total_projects = s.catalog.project_bots.len();
    let mut projects_header = row()
        .w_full()
        .px(8.)
        .pt(20.)
        .pb(6.)
        .gap(6.)
        .items_center()
        .child(label("Projects", SECTION, c.muted).grow(1.));
    if total_projects > 0 {
        projects_header =
            projects_header.child(label(&total_projects.to_string(), META, c.muted.alpha(0.7)));
    }
    nav = nav.child(projects_header);

    let mut search_bar = row()
        .w_full()
        .h(if narrow { 42. } else { 30. })
        .pl(9.)
        .pr(if s.project_filter.text.is_empty() {
            9.
        } else {
            3.
        })
        .gap(7.)
        .items_center()
        .fill(c.search)
        .radius(8.)
        .continuous_corners()
        .border_gradient(1., c.edge, c.edge_soft)
        .child(glyph(&icons::SEARCH, 13., c.muted))
        .child(
            text_input(&s.project_filter, NAV_ITEM)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .h(28.)
                .py(5.)
                .key("project-search")
                .color(c.text)
                .label("Find a project")
                .placeholder("Find a project…", c.muted)
                .on_edit(|s: &mut State| &mut s.project_filter),
        );
    if !s.project_filter.text.is_empty() {
        search_bar = search_bar.child(
            el().size(24., 24.)
                .center()
                .radius(6.)
                .hover_fill(c.hover)
                .role("button")
                .label("Clear project filter")
                .focusable(true)
                .child(glyph(&icons::CLEAR, 11., c.muted))
                .on_press(|s: &mut State| {
                    s.project_filter = rune::TextEdit::new("");
                }),
        );
    }
    nav = nav.child(search_bar);

    let mut projects = well(col().key("project-group"), c, 11.)
        .w_full()
        .shrink()
        .min_h(0.)
        .mt(8.)
        .gap(2.)
        .padding(3.)
        .clip_rounded(11.)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    let filter = s.project_filter.text.trim().to_lowercase();
    let mut visible = 0;
    for p in &s.catalog.project_bots {
        if !p.name.to_lowercase().contains(&filter) {
            continue;
        }
        let selected = !s.in_flight
            && matches!(&s.page, Page::Project(id) | Page::Worker { project: id, .. } if id == &p.id);
        let mut item = button(Page::Project(p.id.clone()), s, c, p.name.clone())
            .hover_fill(if selected { c.active } else { c.well_hover })
            .min_h(row_h)
            .py(3.)
            .child(el().size(18., 18.).center().child(mark(s, Some(p), 18., c)))
            .child(
                label(
                    &p.name,
                    if selected { NAV } else { NAV_ITEM },
                    if selected { c.text } else { c.secondary },
                )
                .grow(1.)
                .shrink()
                .min_w(0.)
                .max_lines(1),
            );
        if selected && !matches!(s.page, Page::Project(_)) {
            item = rail_selected(item, c);
        }
        if let Some(state) = p.activity() {
            item = item.child(status_glyph(state, 12., c));
        } else if p.workers.iter().any(|w| w.run.activity().is_some()) {
            item = item.child(el().size(5., 5.).radius(3.).fill(c.paused.alpha(0.75)));
        }
        projects = projects.child(item);
        visible += 1;
    }
    if let Some(err) = &s.catalog_error {
        projects = projects.child(label(err, META, c.waiting).w_full().wrap().padding(10.));
    } else if visible == 0 {
        let msg = if !filter.is_empty() {
            "No matching projects"
        } else if s.refresh.is_pending() {
            "Loading…"
        } else {
            "No projects"
        };
        projects = projects.child(label(msg, META, c.muted).padding(10.));
    }
    nav = nav.child(projects).child(el().grow(1.));

    if s.desktop_navigation {
        nav = nav.child(sidebar_footer(c, narrow));
    }
    nav
}

/// Usage and Settings share one inset tray pinned under the project list.
fn sidebar_footer(c: &Colors, narrow: bool) -> El {
    let entry = |route: &'static str, name: &'static str, icon: &'static rune::Icon| {
        utility(route, name, c)
            .w(0.)
            .grow(1.)
            .min_w(0.)
            .min_h(if narrow { 40. } else { 30. })
            .px(6.)
            .gap(7.)
            .radius(7.)
            .justify_center()
            .child(glyph(icon, 14., c.secondary))
            .child(label(name, NAV_ITEM, c.secondary).max_lines(1))
    };
    well(row().key("sidebar-footer"), c, 10.)
        .w_full()
        .padding(3.)
        .gap(3.)
        .items_center()
        .child(entry("usage", "Usage", &icons::USAGE))
        .child(el().w(1.).h(14.).fill(c.edge_soft))
        .child(entry("settings", "Settings", &icons::SETTINGS))
        .mt(8.)
        .mb(if narrow { 6. } else { 8. })
}

fn utility(route: &'static str, name: &str, c: &Colors) -> El {
    row()
        .key(route)
        .min_h(32.)
        .px(8.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(name)
        .focusable(true)
        .hover_fill(c.hover)
        .on_press(move |_: &mut State| {
            use std::io::Write;
            let _ = writeln!(std::io::stdout().lock(), "{route}");
        })
}

fn panel_frame(panel: El, c: &Colors) -> El {
    surface(panel, c, PANEL_RADIUS)
}

/// A compact panel header: one 48pt band with a hairline under it.
fn panel_header(c: &Colors) -> El {
    row()
        .w_full()
        .min_h(48.)
        .px(16.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
}

fn flight_view(s: &State, c: &Colors, narrow: bool) -> El {
    let mut needs_you = 0usize;
    let mut working = 0usize;
    let mut paused = 0usize;
    let mut queued = 0usize;
    for p in &s.catalog.project_bots {
        for w in &p.workers {
            match w.run.activity() {
                Some(st) if Colors::needs_attention(st) => needs_you += 1,
                Some("Working") => working += 1,
                Some("Paused") => paused += 1,
                Some(_) => queued += 1,
                None => {}
            }
        }
    }
    let total = needs_you + working + paused + queued;

    let mut summary = row().gap(8.).items_center();
    if needs_you > 0 {
        summary = summary.child(
            row()
                .h(20.)
                .px(7.)
                .items_center()
                .radius(6.)
                .continuous_corners()
                .fill(c.waiting)
                .child(label(&format!("{needs_you} needs you"), BADGE, c.on_action)),
        );
    }
    let mut quiet_parts = Vec::new();
    if working > 0 {
        quiet_parts.push(format!("{working} working"));
    }
    if paused > 0 {
        quiet_parts.push(format!("{paused} paused"));
    }
    if queued > 0 {
        quiet_parts.push(format!("{queued} queued"));
    }
    if !quiet_parts.is_empty() && !narrow {
        summary = summary.child(label(&quiet_parts.join(" · "), META, c.muted));
    }

    let mut heading = panel_header(c)
        .px(if narrow { 8. } else { 16. })
        .child(label("In flight", PAGE_TITLE, c.text));
    if total > 0 {
        heading = heading.child(label(&total.to_string(), META, c.muted));
    }
    heading = heading.child(el().grow(1.)).child(summary);

    let mut top = col().w_full();
    if narrow {
        top = top.child(row().w_full().px(4.).child(open_channels(c)));
    }
    let header = top.child(heading);

    let mut list = col()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .w_full()
        .px(if narrow { 6. } else { 24. })
        .pt(if narrow { 8. } else { 14. })
        .pb(24.)
        .gap(2.)
        .items_center()
        .clip_fade_linear(0., 6., 0., 12.)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });

    let mut groups = 0;
    for p in &s.catalog.project_bots {
        let active: Vec<_> = p
            .workers
            .iter()
            .filter_map(|w| Some((w, w.run.activity()?)))
            .collect();
        if active.is_empty() && p.activity().is_none() {
            continue;
        }
        let mut lead = row()
            .key(format!("flight-project/{}", p.id))
            .w_full()
            .min_h(if narrow { 44. } else { 34. })
            .px(8.)
            .gap(9.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(c.card)
            .hover_fill(c.hover)
            .role("button")
            .label(format!("Open {}", p.name))
            .focusable(true)
            .on_press({
                let page = Page::Project(p.id.clone());
                move |s: &mut State| s.open(page.clone())
            })
            .child(mark(s, Some(p), 20., c))
            .child(
                label(&p.name, LABEL, c.text)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
            );
        if !active.is_empty() {
            lead = lead.child(label(&active.len().to_string(), META, c.muted));
        }
        lead = lead.child(el().grow(1.));
        if let Some(proj_state) = p.activity() {
            lead = lead.child(status_pill(proj_state, c));
        }
        lead = lead.child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted));

        let mut group = col()
            .w_full()
            .max_w(720.)
            .gap(1.)
            .pt(if groups == 0 { 0. } else { 10. })
            .child(lead);
        for (worker, status) in active {
            group = group.child(worker_button(s, p, worker, status, c, narrow));
        }
        list = list.child(group);
        groups += 1;
    }

    if let Some(err) = &s.catalog_error {
        list = list.child(
            row()
                .w_full()
                .max_w(720.)
                .px(12.)
                .py(9.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.3))
                .child(label(err, META, c.waiting).w_full().wrap()),
        );
    } else if groups == 0 {
        let title_msg = if s.refresh.is_pending() {
            "Checking activity…"
        } else {
            "No work in flight"
        };
        let empty = col()
            .w_full()
            .max_w(720.)
            .px(24.)
            .pt(72.)
            .gap(8.)
            .items_center()
            .child(
                el().size(36., 36.)
                    .radius(10.)
                    .continuous_corners()
                    .fill(c.card)
                    .border_gradient(1., c.edge_top, c.edge)
                    .center()
                    .child(glyph(&icons::IN_FLIGHT, 17., c.muted)),
            )
            .child(label(title_msg, TITLE, c.text))
            .child(label(
                "Active, waiting, and paused project workers appear here.",
                META,
                c.muted,
            ));
        list = list.child(empty);
    }

    let page = col()
        .key("flight-page")
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .items_center()
        .child(header)
        .child(list);
    panel_frame(page, c)
}

fn open_channels(c: &Colors) -> El {
    recessed(
        row()
            .key("open-channels")
            .min_h(44.)
            .items_center()
            .role("button")
            .label("Open channels")
            .focusable(true)
            .on_press(|s: &mut State| s.sidebar = true),
        row()
            .child(glyph(&icons::CHEVRON_LEFT, 12., c.secondary).icon_stroke_scale(1.15))
            .child(label("Channels", NAV, c.secondary)),
        c,
    )
}

fn project_team(s: &State, p: &Channel, c: &Colors, width: f32, compact: bool) -> El {
    let mut pane = col().key("project-team").w(width).h_full();
    if compact {
        pane = pane.child(row().w_full().px(4.).child(open_channels(c)));
    }
    let active_count = p
        .workers
        .iter()
        .filter(|w| w.run.activity().is_some())
        .count();
    let mut header = panel_header(c).child(label("Project team", TITLE, c.text));
    if active_count > 0 {
        header = header.child(label(&active_count.to_string(), META, c.muted));
    }
    pane = pane.child(header);
    let row_h = if compact { 52. } else { 44. };
    let project = Page::Project(p.id.clone());
    let mut bot = row()
        .key("team-chat")
        .w_full()
        .min_h(row_h)
        .px(8.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .hover_fill(c.hover)
        .role("button")
        .label("Open project chat")
        .focusable(true)
        .child(mark(s, Some(p), 24., c))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(1.)
                .child(label(&p.name, LABEL, c.text).max_lines(1))
                .child(label("Project bot", META, c.muted)),
        )
        .on_press(move |s: &mut State| s.open(project.clone()));
    if let Some(state) = p.activity() {
        bot = bot.child(status_glyph(state, 13., c));
    }
    if s.page == Page::Project(p.id.clone()) {
        bot = selected_fill(bot, c);
    }
    let mut list = col()
        .w_full()
        .grow(1.)
        .px(8.)
        .pt(8.)
        .pb(12.)
        .gap(1.)
        .clip_fade_linear(0., 6., 0., 12.)
        .scroll(ScrollSpec::default())
        .child(bot);
    let section = |name: &str, count: usize| {
        row()
            .w_full()
            .px(8.)
            .pt(16.)
            .pb(5.)
            .gap(6.)
            .items_center()
            .child(label(name, SECTION, c.muted))
            .child(label(&count.to_string(), META, c.muted.alpha(0.7)))
    };
    for active in [true, false] {
        let workers: Vec<_> = p
            .workers
            .iter()
            .filter(|w| w.run.activity().is_some() == active)
            .collect();
        if workers.is_empty() {
            continue;
        }
        list = list.child(section(
            if active { "In progress" } else { "Recent work" },
            workers.len(),
        ));
        let mut group = well(col(), c, 11.).w_full().gap(2.).padding(3.);
        for worker in workers {
            let page = Page::Worker {
                project: p.id.clone(),
                thread: worker.thread_id.clone(),
            };
            let state = worker.run.display_status();
            let title = worker.task_title();
            let model = worker_model_label(worker);
            let provider = worker.run.driver_kind.as_deref().map_or("Unknown provider", driver_label);
            let mut detail = row().w_full().gap(6.).items_center();
            if Colors::needs_attention(state) {
                detail = detail.child(label(state, META, c.status(state)));
            }
            detail = detail.child(agent_line(s, worker, c));
            let selected = s.page == page;
            let mut item = row()
                .key(format!("team/{}", worker.thread_id))
                .w_full()
                .min_h(row_h)
                .px(8.)
                .py(6.)
                .gap(10.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .hover_fill(if selected { c.active } else { c.well_hover })
                .role("button")
                .label(format!("{title} · {state} · {provider} · {model}"))
                .focusable(true)
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(
                            label(&title, LABEL, if active { c.text } else { c.secondary })
                                .w_full()
                                .max_lines(2),
                        )
                        .child(detail),
                )
                .child(status_glyph(state, 15., c))
                .on_press(move |s: &mut State| s.open(page.clone()));
            if selected {
                item = selected_fill(item, c);
            }
            group = group.child(item);
        }
        list = list.child(group);
    }
    panel_frame(pane.child(list), c)
}

pub(super) fn view(s: &State, cx: &mut Cx<State>) -> El {
    let c = Colors::new(cx.system_dark());
    let width = cx.window_size().0;
    let narrow = s.embedded || width < 720.;
    let [top, right, bottom, left] = cx.safe_area();
    let rail_width = (width * 0.205).clamp(232., 256.);
    let inset = if narrow { PHONE_INSET } else { INSET };
    let mut root = row()
        .w_full()
        .h_full()
        .fill(c.chrome)
        .gap(inset)
        .pt(top + inset)
        .pl(left + if narrow { inset } else { 0. })
        .pr(right + inset)
        .pb(bottom.max(cx.keyboard_inset()) + inset);
    // The full width an inset panel may take after the rail and outer gaps.
    let content_width = width
        - left
        - right
        - if narrow {
            2. * inset
        } else {
            rail_width + 2. * inset
        };
    if !narrow || s.sidebar {
        root = root.child(navigation(
            s,
            &c,
            if narrow { content_width } else { rail_width },
            narrow,
        ));
    }
    if narrow && s.sidebar {
        return root;
    }
    if s.in_flight {
        return root.child(flight_view(s, &c, narrow));
    }

    let project = match &s.page {
        Page::Main => None,
        Page::Project(id) | Page::Worker { project: id, .. } => {
            s.catalog.project_bots.iter().find(|ch| &ch.id == id)
        }
    };
    let split = !narrow && width >= 1000. && project.is_some();
    let team_width = if split {
        (width * 0.22).clamp(220., 300.)
    } else {
        0.
    };
    if let Some(p) = project {
        if !split && s.show_team {
            return root.child(project_team(s, p, &c, content_width, narrow));
        }
        if split {
            root = root.child(project_team(s, p, &c, team_width, false));
        }
    }
    let in_worker = matches!(s.page, Page::Worker { .. });
    let worker = match &s.page {
        Page::Worker { thread, .. } => {
            project.and_then(|p| p.workers.iter().find(|w| &w.thread_id == thread))
        }
        _ => None,
    };
    let worker_title = worker.map(Worker::task_title);
    let title = match &s.page {
        Page::Main => "Tot",
        Page::Project(_) => project.map(|p| p.name.as_str()).unwrap_or("Project"),
        Page::Worker { .. } => worker_title.as_deref().unwrap_or(&s.worker_title),
    };

    let margin = if narrow { 14. } else { 28. };
    let panel_width = content_width - if split { team_width + inset } else { 0. };
    let column = (panel_width - 2. * margin - 2.).clamp(1., 720.);
    let bubble_width = (column * if narrow { 0.86 } else { 0.76 }).max(80.);

    let mut header_col = col()
        .w(column)
        .pt(if narrow { 2. } else { 9. })
        .pb(if narrow { 10. } else { 9. })
        .gap(if narrow { 2. } else { 4. })
        .items_start();
    if narrow {
        header_col = header_col.child(open_channels(&c));
    }
    if !split
        && in_worker
        && let Some(p) = project
    {
        let target = Page::Project(p.id.clone());
        header_col = header_col.child(recessed(
            row()
                .min_h(if narrow { 44. } else { 30. })
                .items_center()
                .role("button")
                .label(format!("Open project {}", p.name))
                .focusable(true)
                .on_press(move |s: &mut State| s.open(target.clone())),
            row()
                .shrink()
                .min_w(0.)
                .child(glyph(&icons::CHEVRON_LEFT, 12., c.secondary).icon_stroke_scale(1.15))
                .child(mark(s, project, 16., &c))
                .child(
                    label(&p.name, META, c.secondary)
                        .shrink()
                        .min_w(0.)
                        .max_lines(1),
                ),
            &c,
        ));
    }

    let mut heading = row()
        .key("conversation-heading")
        .w_full()
        .min_h(30.)
        .gap(10.)
        .items_center();
    if in_worker {
        let st = worker.map_or("Idle", |w| w.run.display_status());
        heading = heading.child(
            el().size(24., 24.)
                .center()
                .child(status_glyph(st, 16., &c)),
        );
    } else {
        heading = heading.child(mark(s, project, 24., &c));
    }

    let worker_role = worker.and_then(Worker::role);
    let role_tag = if in_worker {
        worker_role.as_deref().unwrap_or("Worker")
    } else if project.is_some() {
        "Project bot"
    } else {
        "Main"
    };
    let live_status = if in_worker {
        worker.and_then(|w| w.run.activity())
    } else {
        project.and_then(|p| p.activity())
    };
    let paused_workers = if !in_worker {
        project
            .map(|p| {
                p.workers
                    .iter()
                    .filter(|w| w.run.activity() == Some("Paused"))
                    .count()
            })
            .unwrap_or(0)
    } else {
        0
    };

    let mut title_line = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(label(title, TITLE, c.text).shrink().min_w(0.).max_lines(2))
        .child(role_pill(role_tag, &c));

    let mut headings = col().min_w(0.).grow(1.).shrink().gap(1.).items_start();

    if in_worker {
        let mut sub = row().gap(6.).items_center();
        if let Some(w) = worker {
            sub = sub.child(agent_line(s, w, &c));
        }
        if let Some(st) = live_status.filter(|st| Colors::needs_attention(st)) {
            sub = sub.child(label(st, META, c.status(st)));
        }
        headings = headings.child(title_line).child(sub);
    } else {
        if let Some(st) = live_status {
            title_line = title_line.child(status_pill(st, &c));
        } else if paused_workers > 0 {
            let text_val = if paused_workers == 1 {
                "1 paused".into()
            } else {
                format!("{paused_workers} paused")
            };
            title_line = title_line.child(label(&text_val, META, c.paused));
        }
        headings = headings.child(title_line);
    }

    heading = heading.child(headings);
    if !split && project.is_some() {
        heading = heading.child(capsule(
            row()
                .key("open-team")
                .min_h(if narrow { 44. } else { 30. })
                .items_center()
                .role("button")
                .label("Show project team")
                .focusable(true)
                .on_press(|s: &mut State| s.show_team = true),
            row()
                .hover_fill(c.hover)
                .child(glyph(&icons::IN_FLIGHT, 13., c.secondary))
                .child(label("Team", NAV, c.text)),
            &c,
        ));
    }
    let header = col()
        .w_full()
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(header_col.child(heading));

    let mut transcript = col()
        .key("transcript")
        .w_full()
        .grow(1.)
        .shrink()
        .pt(20.)
        .pb(24.)
        .px(margin)
        .gap(18.)
        .items_center()
        .clip_fade_linear(0., 8., 0., 14.)
        .scroll(ScrollSpec { stick_bottom: true });

    let assistant = if in_worker {
        worker.map(|w| w.name()).unwrap_or("Worker")
    } else {
        title
    };
    let prose = rune_kit::MarkdownStyle::neutral(c.dark)
        .text(c.prose)
        .muted(c.muted)
        .body_font(BODY)
        .link(c.action)
        .link_underline(c.action.alpha(0.35))
        .inline_code_bg(c.raised)
        .code_block(c.card, c.edge)
        .code_block_radius(8.)
        .quote(c.edge_top, 2., 12., c.secondary)
        .paragraph_margin(0., 10.);

    let mut previous_speaker = None;
    let mut rendered_entries = 0usize;
    for (index, message) in s.messages.iter().enumerate() {
        let Some((speaker, body)) = message.presentation(&s.catalog, assistant) else {
            continue;
        };
        let mine = speaker == "You" && message.role == "user";
        let mut item = col()
            .key(format!("entry/{index}"))
            .w(column)
            .gap(6.)
            .items_start();
        let handoff = in_worker && message.is_handoff();
        if mine || handoff {
            let foldable = body.chars().count() > 460 || body.lines().count() > 7;
            let folded = foldable && !s.expanded_messages.contains(body);
            let mut copy = label(body, BUBBLE_BODY, c.text)
                .wrap_anywhere()
                .max_w(bubble_width - 28.)
                .selectable(true);
            if folded {
                copy = copy.max_lines(4);
            }
            let mut bubble = col()
                .max_w(bubble_width)
                .shrink()
                .px(14.)
                .py(9.)
                .corners(if handoff {
                    [16., 16., 16., 6.]
                } else {
                    [16., 16., 6., 16.]
                })
                .continuous_corners()
                .fill(c.raised)
                .border_gradient(1., c.shine, c.raised)
                .items_start()
                .child(copy);
            if foldable {
                let key = body.to_owned();
                bubble = bubble.child(
                    el().min_h(if narrow { 44. } else { 26. })
                        .pt(2.)
                        .center_y()
                        .role("button")
                        .label(if folded {
                            "Show full message"
                        } else {
                            "Show less"
                        })
                        .focusable(true)
                        .child(label(
                            if folded { "Show more" } else { "Show less" },
                            LABEL,
                            c.action,
                        ))
                        .on_press(move |s: &mut State| {
                            if !s.expanded_messages.remove(&key) {
                                s.expanded_messages.insert(key.clone());
                            }
                        }),
                );
            }
            if handoff {
                item = item
                    .child(label(speaker, SECTION, c.secondary))
                    .child(bubble);
            } else {
                item = item.items_end().child(bubble);
            }
        } else {
            let content = rune_kit::Markdown::new(body)
                .autolink(true)
                .selectable(true)
                .on_link_tx(|_: &mut State, target, tx| {
                    if reqwest::Url::parse(target)
                        .is_ok_and(|u| matches!(u.scheme(), "https" | "http"))
                    {
                        let _ = tx.open_url(target);
                    }
                })
                .render(&prose);
            if speaker != assistant && previous_speaker != Some(speaker) {
                item = item.child(role_pill(speaker, &c));
            }
            item = item.child(content.w_full());
        }
        previous_speaker = Some(speaker);
        transcript = transcript.child(item);
        rendered_entries += 1;
    }

    if rendered_entries == 0 && s.history_error.is_none() {
        let hint = if s.history.is_pending() {
            "Loading conversation…"
        } else if in_worker {
            "No messages in this worker thread yet."
        } else {
            "Start a conversation here."
        };
        transcript = transcript.child(
            col()
                .w(column)
                .pt(64.)
                .gap(8.)
                .items_center()
                .child(mark(s, project, 36., &c))
                .child(label(title, TITLE, c.text))
                .child(label(hint, META, c.muted)),
        );
    }

    let mut body = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .items_center()
        .child(header)
        .child(transcript);

    for error in [s.history_error.as_ref(), s.delivery_errors.get(&s.page)]
        .into_iter()
        .flatten()
    {
        body = body.child(
            row()
                .w(column)
                .px(12.)
                .py(8.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.3))
                .child(label(error, META, c.waiting).w_full().wrap_anywhere()),
        );
    }

    if !in_worker && (s.page == Page::Main || project.is_some()) || s.steer_target().is_some() {
        if s.can_chat || s.steer_target().is_some() {
            let sending = s.deliveries.contains_key(&s.page);
            let ready = !s.editor.text.trim().is_empty()
                && s.editor.text.trim().chars().count() <= 20000
                && !sending;
            let send_icon = if sending {
                glyph(&icons::SENDING, 14., c.muted)
            } else {
                glyph(
                    &icons::ARROW_UP,
                    14.,
                    if ready { c.on_action } else { c.muted },
                )
            };
            let mut send_face = el().size(30., 30.).center().radius(15.).fill(if ready {
                c.action
            } else {
                c.pill
            });
            if ready {
                send_face = send_face.gradient(c.action_top, c.action);
            }
            let composer = row()
                .key("composer")
                .w(column)
                .min_h(52.)
                .items_center()
                .gap(8.)
                .pl(16.)
                .pr(4.)
                .radius(16.)
                .continuous_corners()
                .fill(c.composer)
                .border_gradient(1., c.edge_top, c.edge)
                .shadow(4., 16., c.shadow)
                .child(
                    text_input(&s.editor, BODY)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .h(44.)
                        .py(10.5)
                        .key("message")
                        .label(format!("Message {title}"))
                        .color(c.text)
                        .placeholder(format!("Message {title}"), c.muted)
                        .on_edit(|s: &mut State| &mut s.editor)
                        .on_submit(|s: &mut State, _| s.send()),
                )
                .child(
                    el().size(44., 44.)
                        .key("send-button")
                        .center()
                        .role("button")
                        .label(if sending {
                            "Sending message"
                        } else {
                            "Send message"
                        })
                        .focusable(true)
                        .disabled(!ready)
                        .child(send_face.child(send_icon))
                        .on_press(|s: &mut State| s.send()),
                );
            body = body.child(
                col()
                    .w_full()
                    .px(margin)
                    .pt(6.)
                    .pb(if narrow { 10. } else { 16. })
                    .items_center()
                    .child(composer),
            );
        } else {
            body = body.child(label("Read-only connection", META, c.muted).py(14.));
        }
    }

    root.child(panel_frame(body, &c))
}
