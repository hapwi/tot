use super::{Page, State};
use crate::{
    host::{Channel, Worker},
    icons,
};
use rune::{Color, Cx, El, ScrollSpec, TextStyle, col, el, icon, row, text, text_input};

const PAGE_TITLE: TextStyle = TextStyle::new(19., 500.).lh(25.);
const TITLE: TextStyle = TextStyle::new(14.5, 500.).lh(20.);
const BODY: TextStyle = TextStyle::new(14., 400.).lh(22.5);
const BUBBLE_BODY: TextStyle = TextStyle::new(13.5, 400.).lh(20.5);
const NAV: TextStyle = TextStyle::new(13., 500.).lh(18.);
const NAV_ITEM: TextStyle = TextStyle::new(13., 400.).lh(18.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const SECTION: TextStyle = TextStyle::new(11.5, 500.).lh(16.);
const META: TextStyle = TextStyle::new(11.5, 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const CODE_META: TextStyle = TextStyle::new(11., 400.).lh(15.).mono();

struct Colors {
    dark: bool,
    bg: Color,
    side: Color,
    card: Color,
    search: Color,
    raised: Color,
    active: Color,
    hover: Color,
    pill: Color,
    edge: Color,
    edge_top: Color,
    edge_soft: Color,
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
    on_action: Color,
    shadow: Color,
}

impl Colors {
    fn new(dark: bool) -> Self {
        let pick = |light, deep| rune::color::hex(if dark { deep } else { light }).unwrap();
        Self {
            dark,
            bg: pick("#FCFBFA", "#121215"),
            side: pick("#F2F1EE", "#0A0A0C"),
            card: pick("#FFFFFF", "#18181C"),
            search: pick("#EAE8E4", "#131316"),
            raised: pick("#EFECE7", "#1F1F25"),
            active: pick("#E4E2DD", "#212127"),
            hover: pick("#EAE8E4", "#1A1A1F"),
            pill: pick("#E8E6E1", "#222228"),
            edge: pick("#E2E0DC", "#24242A"),
            edge_top: pick("#EAE8E4", "#303038"),
            edge_soft: pick("#ECEAE6", "#1D1D22"),
            mark_edge: if dark {
                rune::color::hex("#FFFFFF").unwrap().alpha(0.09)
            } else {
                rune::color::hex("#000000").unwrap().alpha(0.08)
            },
            text: pick("#1B1B1F", "#EFEFF2"),
            prose: pick("#2B2B31", "#D7D6DC"),
            secondary: pick("#56555F", "#A8A6AF"),
            muted: pick("#82808A", "#76747E"),
            working: pick("#1F7A5F", "#67C3A4"),
            working_bg: pick("#E6F4EF", "#162923"),
            paused: pick("#9A631B", "#D4A15A"),
            paused_bg: pick("#FBF2E4", "#261F15"),
            waiting: pick("#B535B8", "#E47BE8"),
            waiting_bg: pick("#F8E8F9", "#2D1930"),
            action: pick("#7E3EA8", "#D68CE6"),
            on_action: pick("#FFFFFF", "#121015"),
            shadow: if dark {
                rune::color::hex("#000000").unwrap().alpha(0.34)
            } else {
                rune::color::hex("#000000").unwrap().alpha(0.06)
            },
        }
    }

    fn status(&self, value: &str) -> Color {
        match value {
            "Working" => self.working,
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

fn status_pill(status: &str, c: &Colors) -> El {
    let urgent = Colors::needs_attention(status);
    let (bg, fg, border) = if urgent {
        (c.waiting, c.on_action, c.waiting)
    } else {
        (
            c.status_bg(status),
            c.status(status),
            c.status(status).alpha(0.24),
        )
    };
    let mut pill = row()
        .h(22.)
        .px(8.)
        .gap(5.)
        .items_center()
        .radius(11.)
        .fill(bg)
        .border(1., border);
    if !urgent {
        pill = pill.child(el().size(5., 5.).radius(3.).fill(fg));
    }
    pill.child(label(status, BADGE, fg))
}

fn role_pill(text_value: &str, c: &Colors) -> El {
    row()
        .h(20.)
        .px(7.)
        .items_center()
        .radius(6.)
        .fill(c.pill)
        .child(label(text_value, BADGE, c.secondary))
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
    let radius = (size * 0.25).clamp(4.5, 8.5);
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
    let font = TextStyle::new((size * 0.45).clamp(9.5, 13.), 500.).lh(size);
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

fn button(page: Page, s: &State, c: &Colors, name: String) -> El {
    let key = match &page {
        Page::Main => "main".to_owned(),
        Page::Project(id) => format!("project/{id}"),
        Page::Worker { thread, .. } => format!("worker/{thread}"),
    };
    let selected = !s.in_flight && page == s.page;
    let mut button = row()
        .key(key)
        .w_full()
        .min_h(44.)
        .gap(10.)
        .px(10.)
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
        button = button
            .fill(c.active)
            .border_gradient(1., c.edge_top, c.edge);
    }
    button
}

fn driver_label(kind: &str) -> &str {
    match kind {
        "codex" => "Codex",
        "claudeAgent" | "claude" => "Claude",
        "grok" => "Grok",
        "cursor" => "Cursor",
        other => other,
    }
}

fn worker_button(
    s: &State,
    project: &Channel,
    worker: &Worker,
    status: &str,
    c: &Colors,
    narrow: bool,
) -> El {
    let details = if worker.name() == worker.title {
        status.to_string()
    } else {
        format!("{} · {status}", worker.name())
    };
    let owner = if worker.name() != worker.title {
        Some(worker.name())
    } else {
        worker.run.driver_kind.as_deref().map(driver_label)
    };
    let model = worker.run.model.as_deref().filter(|m| !m.is_empty());

    let mut meta = row().w_full().gap(6.).items_center();
    if let Some(owner_name) = owner {
        meta = meta.child(label(owner_name, META, c.secondary));
    }
    if let Some(model_name) = model {
        if owner.is_some() {
            meta = meta.child(label("·", META, c.muted));
        }
        meta = meta.child(label(model_name, CODE_META, c.muted).max_lines(1));
    }
    if owner.is_none() && model.is_none() {
        meta = meta.child(label("Worker thread", META, c.muted));
    }

    let dot_color = c.status(status);
    let halo = el()
        .size(18., 18.)
        .radius(9.)
        .fill(c.status_bg(status))
        .center()
        .child(el().size(6., 6.).radius(3.).fill(dot_color));

    let page = Page::Worker {
        project: project.id.clone(),
        thread: worker.thread_id.clone(),
    };
    let selected = !s.in_flight && page == s.page;
    let mut node = row()
        .key(format!("worker/{}", worker.thread_id))
        .w_full()
        .min_h(if narrow { 58. } else { 54. })
        .px(14.)
        .py(11.)
        .gap(12.)
        .items_center()
        .role("button")
        .label(format!("{} · {details}", worker.title))
        .focusable(true)
        .hover_fill(c.hover)
        .border_sides([1., 0., 0., 0.], c.edge_soft)
        .on_press(move |s: &mut State| s.open(page.clone()))
        .child(halo)
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(3.)
                .items_start()
                .child(
                    label(worker.task_title(), NAV, c.text)
                        .w_full()
                        .max_lines(2),
                )
                .child(meta),
        )
        .child(status_pill(status, c))
        .child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted));
    if selected {
        node = node.fill(c.active);
    }
    node
}

fn navigation(s: &State, c: &Colors, width: f32, narrow: bool) -> El {
    let mut nav = col()
        .key("channels")
        .w(width)
        .h_full()
        .fill(c.side)
        .px(10.)
        .pt(if narrow { 8. } else { 6. });

    nav = nav.child(
        row()
            .w_full()
            .min_h(46.)
            .px(10.)
            .gap(9.)
            .items_center()
            .child(mark(s, None, 24., c))
            .child(label("Tot", PAGE_TITLE, c.text)),
    );
    let mut primary = col().w_full().gap(2.);
    if !s.embedded {
        let home = if s.desktop_navigation {
            utility("main-chat", "Main chat", c)
        } else {
            button(Page::Main, s, c, "Main chat".into())
        };
        primary = primary.child(
            home.min_h(if narrow { 46. } else { 38. })
                .py(5.)
                .gap(10.)
                .child(
                    el().size(22., 22.)
                        .center()
                        .child(glyph(&icons::CHAT, 16., c.secondary)),
                )
                .child(label("Main chat", NAV, c.text)),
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
        c.muted
    };
    let mut flight = row()
        .w_full()
        .min_h(if narrow { 44. } else { 34. })
        .px(10.)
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
            el().size(22., 22.)
                .center()
                .child(glyph(&icons::IN_FLIGHT, 15., flight_icon_color)),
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
        let (badge_bg, badge_fg) = if any_attention {
            (c.waiting, c.on_action)
        } else {
            (c.pill, c.secondary)
        };
        flight = flight.child(
            el().min_w(20.)
                .h(18.)
                .px(6.)
                .center()
                .radius(9.)
                .fill(badge_bg)
                .child(label(&task_count.to_string(), BADGE, badge_fg)),
        );
    }
    if s.in_flight {
        flight = flight
            .fill(c.active)
            .border_gradient(1., c.edge_top, c.edge);
    }
    primary = primary.child(flight);
    nav = nav.child(primary);

    // Projects section header + count
    let total_projects = s.catalog.project_bots.len();
    let mut projects_header = row()
        .w_full()
        .px(10.)
        .pt(20.)
        .pb(7.)
        .items_center()
        .child(label("Projects", SECTION, c.muted).grow(1.));
    if total_projects > 0 {
        projects_header = projects_header.child(label(
            &total_projects.to_string(),
            META,
            c.muted.alpha(0.75),
        ));
    }
    nav = nav.child(projects_header);

    // Search input with vector icon and clear button
    let mut search_bar = row()
        .w_full()
        .h(if narrow { 42. } else { 32. })
        .pl(10.)
        .pr(if s.project_filter.text.is_empty() {
            10.
        } else {
            4.
        })
        .gap(7.)
        .items_center()
        .fill(c.search)
        .radius(8.)
        .continuous_corners()
        .border(1., c.edge)
        .child(glyph(&icons::SEARCH, 13., c.muted))
        .child(
            text_input(&s.project_filter, NAV_ITEM)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .h(30.)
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
                .hover_fill(c.active)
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

    let mut projects = col()
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .gap(2.)
        .pt(8.)
        .pb(14.)
        .clip_fade_linear(0., 6., 0., 16.)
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
            .min_h(if narrow { 44. } else { 34. })
            .py(4.)
            .child(el().size(22., 22.).center().child(mark(s, Some(p), 20., c)))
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
        if selected {
            item = item.fill(c.active);
        }
        if let Some(state) = p.activity() {
            item = item.child(el().size(6., 6.).radius(3.).fill(c.status(state)));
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
    nav = nav.child(projects);

    if s.desktop_navigation {
        let footer = row()
            .w_full()
            .items_center()
            .gap(4.)
            .pt(8.)
            .pb(2.)
            .border_sides([1., 0., 0., 0.], c.edge_soft)
            .child(
                utility("usage", "Usage", c)
                    .grow(1.)
                    .child(glyph(&icons::USAGE, 14., c.muted))
                    .child(label("Usage", NAV_ITEM, c.secondary)),
            )
            .child(
                utility("settings", "Settings", c)
                    .grow(1.)
                    .child(glyph(&icons::SETTINGS, 14., c.muted))
                    .child(label("Settings", NAV_ITEM, c.secondary)),
            );
        nav = nav.child(footer);
    }
    nav
}

fn utility(route: &'static str, name: &str, c: &Colors) -> El {
    row()
        .key(route)
        .min_h(34.)
        .px(10.)
        .gap(8.)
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

fn panel_frame(panel: El, c: &Colors, narrow: bool) -> El {
    let panel = panel.fill(c.bg);
    if narrow {
        panel
    } else {
        panel.border_sides([0., 0., 0., 1.], c.edge_soft)
    }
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

    let margin = if narrow { 16. } else { 36. };
    let mut header_inner = col()
        .w_full()
        .max_w(720.)
        .py(if narrow { 8. } else { 14. })
        .gap(4.)
        .items_start();
    if narrow {
        header_inner = header_inner.child(open_channels(c));
    }

    let mut summary = row().gap(8.).items_center();
    if needs_you > 0 {
        summary = summary.child(
            row()
                .h(22.)
                .px(9.)
                .items_center()
                .radius(11.)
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
    if !quiet_parts.is_empty() {
        summary = summary.child(label(&quiet_parts.join(" · "), META, c.muted));
    }

    let heading_row = row()
        .w_full()
        .gap(10.)
        .items_center()
        .child(
            el().size(28., 28.)
                .radius(8.)
                .continuous_corners()
                .fill(c.pill)
                .center()
                .child(glyph(&icons::IN_FLIGHT, 15., c.secondary)),
        )
        .child(label("In flight", PAGE_TITLE, c.text).grow(1.))
        .child(summary);

    let header = col()
        .w_full()
        .px(margin)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(header_inner.child(heading_row));

    let mut list = col()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .w_full()
        .px(margin)
        .pt(22.)
        .pb(28.)
        .gap(14.)
        .items_center()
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
        let worker_count_label = match active.len() {
            0 => String::new(),
            1 => "1 worker".into(),
            n => format!("{n} workers"),
        };
        let mut lead = row()
            .key(format!("flight-project/{}", p.id))
            .w_full()
            .min_h(48.)
            .px(14.)
            .py(10.)
            .gap(10.)
            .items_center()
            .role("button")
            .label(format!("Open {}", p.name))
            .focusable(true)
            .hover_fill(c.hover)
            .on_press({
                let page = Page::Project(p.id.clone());
                move |s: &mut State| s.open(page.clone())
            })
            .child(mark(s, Some(p), 24., c))
            .child(label(&p.name, TITLE, c.text).grow(1.).max_lines(1));
        if let Some(proj_state) = p.activity() {
            lead = lead.child(status_pill(proj_state, c));
        } else if !worker_count_label.is_empty() {
            lead = lead.child(label(&worker_count_label, META, c.muted));
        }
        lead = lead.child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted));

        let mut card = col()
            .w_full()
            .max_w(720.)
            .fill(c.card)
            .radius(12.)
            .continuous_corners()
            .clip_rounded(12.)
            .border_gradient(1., c.edge_top, c.edge)
            .child(lead);
        for (worker, status) in active {
            card = card.child(worker_button(s, p, worker, status, c, narrow));
        }
        list = list.child(card);
        groups += 1;
    }

    if let Some(err) = &s.catalog_error {
        list = list.child(
            row()
                .w_full()
                .max_w(720.)
                .px(14.)
                .py(10.)
                .radius(10.)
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
            .py(32.)
            .gap(8.)
            .items_center()
            .fill(c.card)
            .radius(12.)
            .continuous_corners()
            .border(1., c.edge)
            .child(
                el().size(36., 36.)
                    .radius(18.)
                    .fill(c.pill)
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
    panel_frame(page, c, narrow)
}

fn open_channels(c: &Colors) -> El {
    row()
        .key("open-channels")
        .min_h(44.)
        .items_center()
        .gap(5.)
        .pr(10.)
        .radius(8.)
        .hover_fill(c.hover)
        .role("button")
        .label("Open channels")
        .focusable(true)
        .child(glyph(&icons::CHEVRON_LEFT, 15., c.secondary))
        .child(label("Channels", NAV, c.secondary))
        .on_press(|s: &mut State| s.sidebar = true)
}

fn project_team(s: &State, p: &Channel, c: &Colors, width: f32, compact: bool) -> El {
    let mut pane = col()
        .key("project-team")
        .w(width)
        .h_full()
        .fill(c.bg)
        .border_sides([0., 1., 0., 0.], c.edge_soft);
    if compact {
        pane = pane.child(open_channels(c));
    }
    pane = pane.child(
        row()
            .w_full()
            .min_h(54.)
            .px(16.)
            .gap(9.)
            .items_center()
            .border_sides([0., 0., 1., 0.], c.edge_soft)
            .child(label("Project team", TITLE, c.text)),
    );
    let project = Page::Project(p.id.clone());
    let bot = row()
        .key("team-chat")
        .w_full()
        .min_h(46.)
        .px(10.)
        .gap(10.)
        .items_center()
        .radius(7.)
        .fill(if s.page == project { c.active } else { c.bg })
        .hover_fill(c.hover)
        .role("button")
        .label("Open project chat")
        .focusable(true)
        .child(mark(s, Some(p), 26., c))
        .child(
            col()
                .gap(2.)
                .child(label(&p.name, NAV, c.text))
                .child(label("Project bot", META, c.secondary)),
        )
        .on_press(move |s: &mut State| s.open(project.clone()));
    let mut list = col()
        .w_full()
        .grow(1.)
        .px(8.)
        .pt(10.)
        .gap(3.)
        .scroll(ScrollSpec::default())
        .child(bot);
    let section = |name: &str| label(name, SECTION, c.muted).px(10.).pt(17.).pb(5.);
    for active in [true, false] {
        let mut added = false;
        for worker in p
            .workers
            .iter()
            .filter(|w| w.run.activity().is_some() == active)
        {
            if !added {
                list = list.child(section(if active { "In progress" } else { "Recent work" }));
                added = true;
            }
            let page = Page::Worker {
                project: p.id.clone(),
                thread: worker.thread_id.clone(),
            };
            let state = worker
                .run
                .activity()
                .unwrap_or(match worker.run.status.as_str() {
                    "completed" | "succeeded" => "Finished",
                    "failed" => "Failed",
                    "interrupted" | "cancelled" => "Stopped",
                    other => other,
                });
            let model = worker
                .run
                .model
                .as_deref()
                .or(worker.run.driver_kind.as_deref());
            let subtitle = match model {
                Some(m) if m != worker.task_title() => format!("{state} · {m}"),
                _ => state.to_owned(),
            };
            let title = worker.task_title();
            list = list.child(
                row()
                    .key(format!("team/{}", worker.thread_id))
                    .w_full()
                    .min_h(52.)
                    .px(10.)
                    .py(7.)
                    .gap(10.)
                    .items_center()
                    .radius(7.)
                    .fill(if s.page == page { c.active } else { c.bg })
                    .hover_fill(c.hover)
                    .role("button")
                    .label(format!("{title} · {subtitle}"))
                    .focusable(true)
                    .child(el().size(24., 24.).center().child(glyph(
                        &icons::IN_FLIGHT,
                        17.,
                        c.status(state),
                    )))
                    .child(
                        col()
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .gap(3.)
                            .child(label(title, NAV, c.text).w_full().max_lines(2))
                            .child(label(&subtitle, META, c.secondary).w_full().max_lines(1)),
                    )
                    .on_press(move |s: &mut State| s.open(page.clone())),
            );
        }
    }
    pane.child(list)
}

pub(super) fn view(s: &State, cx: &mut Cx<State>) -> El {
    let c = Colors::new(cx.system_dark());
    let width = cx.window_size().0;
    let narrow = s.embedded || width < 720.;
    let [top, right, bottom, left] = cx.safe_area();
    let rail_width = (width * 0.17).clamp(190., 224.);
    let inset = 0.;
    let mut root = row()
        .w_full()
        .h_full()
        .fill(c.side)
        .gap(0.)
        .pt(top + inset)
        .pl(left)
        .pr(right + inset)
        .pb(bottom.max(cx.keyboard_inset()) + inset);
    if !narrow || s.sidebar {
        root = root.child(navigation(
            s,
            &c,
            if narrow {
                width - left - right
            } else {
                rail_width
            },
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
    let split = !narrow && width >= 960. && project.is_some();
    let team_width = if split {
        (width * 0.22).clamp(214., 300.)
    } else {
        0.
    };
    if let Some(p) = project {
        if !split && s.show_team {
            return root.child(project_team(
                s,
                p,
                &c,
                width - left - right - if narrow { 0. } else { rail_width },
                narrow,
            ));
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
    let title = match &s.page {
        Page::Main => "Tot",
        Page::Project(_) => project.map(|p| p.name.as_str()).unwrap_or("Project"),
        Page::Worker { .. } => worker.map(|w| w.task_title()).unwrap_or(&s.worker_title),
    };

    let margin = if narrow { 16. } else { 26. };
    let panel_width = width
        - left
        - right
        - if narrow {
            0.
        } else {
            rail_width + inset + team_width
        };
    let column = (panel_width - 2. * margin - if narrow { 0. } else { 2. }).clamp(1., 720.);
    let bubble_width = (column * if narrow { 0.86 } else { 0.76 }).max(80.);

    let mut header_col = col()
        .w(column)
        .pt(if narrow { 4. } else { 12. })
        .pb(if narrow { 12. } else { 12. })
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
        header_col = header_col.child(
            row()
                .min_h(if narrow { 44. } else { 30. })
                .px(8.)
                .gap(7.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.pill)
                .hover_fill(c.active)
                .role("button")
                .label(format!("Open project {}", p.name))
                .focusable(true)
                .child(glyph(&icons::CHEVRON_LEFT, 13., c.muted))
                .child(mark(s, project, 18., &c))
                .child(
                    label(&p.name, META, c.secondary)
                        .shrink()
                        .min_w(0.)
                        .max_lines(1),
                )
                .on_press(move |s: &mut State| s.open(target.clone())),
        );
    }

    let mut heading = row()
        .key("conversation-heading")
        .w_full()
        .gap(11.)
        .items_center();
    if !in_worker {
        heading = heading.child(mark(s, project, if narrow { 28. } else { 30. }, &c));
    }

    let role_tag = if in_worker {
        "Worker"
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

    let mut headings = col().min_w(0.).grow(1.).shrink().gap(2.).items_start();

    if in_worker {
        let model = worker
            .and_then(|w| w.run.model.as_deref())
            .filter(|m| !m.is_empty());
        let mut sub = row().gap(6.).items_center();
        if let Some(st) = live_status {
            sub = sub
                .child(el().size(6., 6.).radius(3.).fill(c.status(st)))
                .child(label(st, META, c.status(st)));
        } else {
            sub = sub.child(label("Inactive", META, c.muted));
        }
        if let Some(model_name) = model.filter(|name| *name != title) {
            sub = sub
                .child(label("·", META, c.muted))
                .child(label(model_name, CODE_META, c.muted));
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
            title_line = title_line.child(
                row()
                    .h(20.)
                    .px(7.)
                    .gap(5.)
                    .items_center()
                    .radius(10.)
                    .fill(c.paused_bg)
                    .child(el().size(5., 5.).radius(3.).fill(c.paused))
                    .child(label(&text_val, BADGE, c.paused)),
            );
        }
        headings = headings.child(title_line);
    }

    heading = heading.child(headings);
    if !split && project.is_some() {
        heading = heading.child(
            row()
                .key("open-team")
                .min_h(44.)
                .items_center()
                .gap(6.)
                .role("button")
                .label("Show project team")
                .focusable(true)
                .child(glyph(&icons::IN_FLIGHT, 14., c.secondary))
                .child(label("Team", NAV, c.text))
                .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted))
                .on_press(|s: &mut State| s.show_team = true),
        );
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
        .clip_fade_linear(0., 6., 0., 10.)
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
                .py(10.)
                .corners([14., 14., 5., 14.])
                .continuous_corners()
                .fill(c.raised)
                .border(1., c.edge)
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
                .pt(56.)
                .gap(10.)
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
                .radius(9.)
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
                glyph(&icons::SENDING, 15., c.muted)
            } else {
                glyph(
                    &icons::ARROW_UP,
                    15.,
                    if ready { c.on_action } else { c.muted },
                )
            };
            let composer = row()
                .key("composer")
                .w(column)
                .min_h(52.)
                .items_center()
                .gap(8.)
                .pl(16.)
                .pr(6.)
                .radius(14.)
                .continuous_corners()
                .border_gradient(1., c.edge_top, c.edge)
                .fill(c.card)
                .shadow(2., 12., c.shadow)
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
                        .child(
                            el().size(32., 32.)
                                .center()
                                .radius(10.)
                                .continuous_corners()
                                .fill(if ready { c.action } else { c.active })
                                .child(send_icon),
                        )
                        .on_press(|s: &mut State| s.send()),
                );
            body = body.child(
                col()
                    .w_full()
                    .px(margin)
                    .pt(6.)
                    .pb(if narrow { 12. } else { 18. })
                    .items_center()
                    .child(composer),
            );
        } else {
            body = body.child(label("Read-only connection", META, c.muted).py(14.));
        }
    }

    root.child(panel_frame(body, &c, narrow))
}
