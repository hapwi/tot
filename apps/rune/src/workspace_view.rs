use super::{Page, State};
use crate::{
    activity,
    decisions::{self, DecisionTarget, DrawerScope},
    desktop_surfaces::{self, DesktopSurface},
    host::{Channel, Worker},
    icons, outbox, project_pin, provider_icons,
};
use rune::{Color, Cursor, Cx, El, Key, ScrollSpec, Shadow, TextStyle, col, el, icon, row, text, text_input};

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

/// Desktop top chrome band & sidebar toggle geometry. Kept identical across open/closed
/// sidebar, narrow desktop, and Work area states so the toggle never jumps.
const CHROME_TOP_OFFSET: f32 = INSET;
const CHROME_BAND_H: f32 = 42.;
const CHROME_LEADING_X: f32 = 10.;
const CHROME_LIGHTS_GAP: f32 = 8.;
const SIDEBAR_TOGGLE_W: f32 = 34.;
const SIDEBAR_TOGGLE_H: f32 = 28.;

/// Theme tokens from the user's Tot appearance (bundled themes, light and dark).
type Colors = crate::appearance::ThemeColors;

fn label(t: &str, font: TextStyle, color: Color) -> El {
    text(t.to_owned()).font(font).color(color)
}

fn glyph(i: &'static rune::Icon, size: f32, color: Color) -> El {
    icon(i, size).color(color)
}

/// A state as an icon alone. Its name stays available as the tooltip; rows that contain it
/// also carry the state in their accessible label.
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
    glyph(shape, size, c.status(status)).help(status.to_owned())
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

/// A soft, theme-tinted state pill. Attention uses the same quiet tint as other states, so
/// one decision never stacks into several bright badges.
fn status_pill(s: &State, status: &str, c: &Colors) -> El {
    let (bg, fg) = (c.status_bg(status), c.status(status));
    let lead = if status == "Working" {
        activity::working_glyph(&s.activity, 11., 12., status)
    } else {
        el().size(5., 5.).radius(3.).fill(fg)
    };
    row()
        .h(20.)
        .px(7.)
        .gap(5.)
        .items_center()
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .child(lead)
        .child(label(status, BADGE, fg))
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
    // Every project, Tot's own included, shows its own icon or initials; the orb is Tot chat.
    let is_orb = c.is_none();
    let icon_pixels = if is_orb {
        s.orb.observe_display_pt(size);
        Some(s.orb.pixels())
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

/// A compact lit capsule. The capsule is the hit target, so hover, focus and the pointer
/// all follow what the user sees.
fn capsule(target: El, c: &Colors) -> El {
    target
        .px(9.)
        .gap(6.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .fill(c.card)
        .hover_fill(c.hover)
        .border_gradient(1., c.edge_top, c.edge)
        .cursor(Cursor::Pointer)
}

/// A compact return control sunk into its panel: a dark inner well with a deeper top and side
/// edge and a faint lit lower rim. The well is the hit target.
fn recessed(target: El, c: &Colors) -> El {
    well(target, c, 9.)
        .pl(7.)
        .pr(10.)
        .gap(5.)
        .items_center()
        .hover_fill(c.well_hover)
        .cursor(Cursor::Pointer)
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

/// Compact identity shared by the team list, In flight, and the worker header: provider
/// mark and model. Elapsed time sits apart, in the row's trailing cluster.
fn agent_line(s: &State, worker: &Worker, c: &Colors) -> El {
    let kind = worker.run.driver_kind.as_deref().filter(|k| !k.is_empty());
    let mut line = row().shrink().min_w(0.).gap(6.).items_center()
        .child(provider_mark(s, kind, 14., c));
    let model = worker_model_label(worker);
    if !model.is_empty() {
        line = line.child(label(&model, META, c.secondary).min_w(0.).shrink().max_lines(1));
    }
    line
}

/// How long the worker has run (frozen once it stopped), by the host's clock.
fn elapsed_text(s: &State, worker: &Worker) -> Option<String> {
    let timing = worker.run.timing.as_ref()?;
    let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
    Some(timing.elapsed(now))
}

/// A worker row's right-aligned end: elapsed time, then the state glyph in a fixed slot.
fn trailing(s: &State, worker: &Worker, status: &str, c: &Colors) -> El {
    let mut end = row().gap(8.).items_center();
    if let Some(time) = elapsed_text(s, worker) {
        end = end.child(label(&time, CODE_META, c.muted).key(format!("elapsed/{}", worker.thread_id)));
    }
    end.child(activity::status_slot(&s.activity, status, 15., 16., c))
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
    if let Some(time) = elapsed_text(s, worker) {
        description.push(time);
    }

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
    let selected = page == s.page;
    let mut node = row()
        .key(format!("worker/{}", worker.thread_id))
        .w_full()
        .min_h(if narrow { 56. } else { 50. })
        .px(8.)
        .py(7.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(description.join(" · "))
        .focusable(true)
        .hover_fill(if selected { c.active } else { c.well_hover })
        .cursor(Cursor::Pointer)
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
        )
        .child(trailing(s, worker, status, c));
    if selected {
        node = selected_fill(node, c);
    }
    node
}

/// `toggle_lead` is the toggle's x offset from the rail's leading edge.
fn navigation(s: &State, c: &Colors, width: f32, narrow: bool, toggle_lead: f32) -> El {
    let row_h = if narrow { 44. } else { 32. };
    let pad = if narrow { 4. } else { 10. };
    let mut nav = col()
        .key("channels")
        .w(width)
        .h_full()
        .min_h(0.)
        .px(pad)
        .pt(if narrow && s.embedded { 6. } else { 0. });

    // On a narrow window the band runs across the window's top instead.
    if !s.embedded && !narrow {
        nav = nav.child(chrome_band(
            s,
            c,
            (toggle_lead - pad).max(0.),
            0.,
            SIDEBAR_TOGGLE_H + 2.,
        ));
    }
    let mut primary = col().w_full().gap(1.).pt(if s.embedded { 0. } else { 4. });
    // One orb row is both Tot's identity and the way back to the main conversation.
    let home_selected = !s.in_flight && s.page == Page::Main;
    let home = button(Page::Main, s, c, "Tot chat".into())
        .min_h(row_h + 4.)
        .py(4.)
        .key("main")
        .child(mark(s, None, 22., c))
        .child(label(
            "Tot chat",
            if home_selected { NAV } else { NAV_ITEM },
            if home_selected { c.text } else { c.secondary },
        ));
    primary = primary.child(if narrow && s.embedded {
        row().w_full().pr(56.).child(home)
    } else {
        home
    });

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
            s.surfaces.close();
            s.work_area = false;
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
    if !s.embedded {
        let open = s.work_area;
        let mut work = utility("work-area", "Work area", c)
            .on_press(|s: &mut State| s.open_work_area())
            .help(if cfg!(target_os = "macos") { "Work area (⌘E)" } else { "Work area (Ctrl+E)" })
            .min_h(row_h)
            .child(el().size(18., 18.).center().child(glyph(
                &icons::WORK_AREA,
                15.,
                if open { c.text } else { c.secondary },
            )))
            .child(label("Work area", if open { NAV } else { NAV_ITEM }, if open { c.text } else { c.secondary }));
        if open {
            work = rail_selected(work, c);
        }
        primary = primary.child(work);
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
                .on_input_key(|s: &mut State, ev, tx| {
                    // Escape clears the filter first, then leaves the field.
                    if ev.key == Key::Escape && !s.project_filter.text.is_empty() {
                        s.project_filter = rune::TextEdit::new("");
                        return true;
                    }
                    if ev.key == Key::Escape {
                        tx.blur();
                        return true;
                    }
                    false
                })
                .grow(1.)
                .shrink()
                .min_w(0.)
                .h(28.)
                .py(5.)
                .key("project-search")
                .color(c.text)
                .label("Find a project")
                .placeholder(
                    if cfg!(target_os = "macos") && !narrow { "Find a project…  ⌘K" } else { "Find a project…" },
                    c.muted,
                )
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
        .mb(if s.desktop_navigation { 0. } else { 4. })
        .gap(2.)
        .padding(4.)
        .clip_rounded(11.)
        .scroll_margin(4.)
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
        let menu_id = p.id.clone();
        let mut item = button(Page::Project(p.id.clone()), s, c, p.name.clone())
            .hover_fill(if selected { c.active } else { c.well_hover })
            .min_h(row_h)
            .py(3.)
            .on_secondary_press(move |s: &mut State, press, tx| {
                s.pins.open_menu(menu_id.clone(), press);
                tx.focus_when_shown("project-menu-pin", true);
            })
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
        if p.pinned {
            item = item.child(
                el().key(format!("sidebar-pin/{}", p.id))
                    .size(14., 16.)
                    .center()
                    .help("Pinned")
                    .child(glyph(&icons::PIN, 11., c.muted.alpha(0.75))),
            );
        }
        let slot_key = format!("sidebar-status/{}", p.id);
        let trailing_slot = if let Some(state) = activity::channel_sidebar_status(p, &s.decisions) {
            activity::status_slot(&s.activity, state, 12., 16., c).key(slot_key)
        } else {
            activity::empty_status_slot(16.).key(slot_key)
        };
        item = item.child(trailing_slot);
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
    if let Some(err) = &s.pins.error {
        nav = nav.child(project_pin::error_banner(
            err,
            c,
            narrow,
            |s: &mut State| {
                s.retry_project_pin();
            },
            |s: &mut State| s.pins.dismiss_error(),
        ));
    }
    nav = nav.child(el().grow(1.));

    if s.desktop_navigation {
        nav = nav.child(sidebar_footer(s, c, narrow));
    }
    nav
}

fn sidebar_footer(s: &State, c: &Colors, narrow: bool) -> El {
    let hit = if narrow { 44. } else { 32. };
    let active = s.surfaces.active();
    let usage = active == Some(DesktopSurface::Usage);
    let settings = active == Some(DesktopSurface::Settings);
    let mut usage_row = utility("usage", "Usage", c)
        .on_press(|s: &mut State| s.open_surface(DesktopSurface::Usage))
        .grow(1.)
        .min_h(hit)
        .child(el().size(18., 18.).center().child(glyph(&icons::USAGE, 16., if usage { c.text } else { c.secondary })))
        .child(label("Usage", if usage { NAV } else { NAV_ITEM }, if usage { c.text } else { c.secondary }));
    if usage {
        usage_row = rail_selected(usage_row, c);
    }
    let gear = utility("settings", "Settings", c)
        .on_press(|s: &mut State| s.open_surface(DesktopSurface::Settings));
    let gear = if settings { rail_selected(gear.radius(9.), c) } else { well(gear, c, 9.).hover_fill(c.well_hover) };
    row()
        .key("sidebar-footer")
        .w_full()
        .items_center()
        .gap(6.)
        .mt(8.)
        .mb(4.)
        .child(usage_row)
        .child(
            gear.size(hit, hit)
                .px(0.)
                .justify_center()
                .help(if cfg!(target_os = "macos") { "Settings (⌘,)" } else { "Settings (Ctrl+,)" })
                .child(glyph(&icons::SETTINGS, 16., if settings { c.text } else { c.secondary })),
        )
}

fn utility(route_name: &'static str, name: &str, c: &Colors) -> El {
    row()
        .key(route_name)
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
}

/// A transcript row's key: the message's id when it has one, so the row keeps its identity
/// as history refreshes or earlier pages arrive above it.
pub(crate) fn entry_key(message: &crate::transcript::Message, index: usize) -> String {
    message
        .id
        .as_ref()
        .map_or_else(|| format!("entry/{index}"), |id| format!("entry/{id}"))
}

/// Window-relative leading x for the desktop sidebar toggle: clears native macOS traffic lights
/// (or left-side desktop caption controls) with native breathing room, and aligns cleanly to the
/// sidebar's leading edge when no leading window controls are present.
fn sidebar_toggle_x(left: f32, leading_chrome: f32) -> f32 {
    if leading_chrome > 0. {
        left + (leading_chrome + CHROME_LIGHTS_GAP).max(CHROME_LEADING_X)
    } else {
        left + CHROME_LEADING_X
    }
}

/// Shows or hides navigation with a quiet Rune inset hit target that stays visually
/// discoverable at rest, on hover, and under keyboard focus.
fn sidebar_toggle(s: &State, c: &Colors) -> El {
    let open = if s.narrow.get() { s.sidebar } else { !s.rail_hidden };
    let action = if open { "Hide sidebar" } else { "Show sidebar" };
    let shortcut = if cfg!(target_os = "macos") { "⌘B" } else { "Ctrl+B" };
    let icon_color = if open { c.secondary } else { c.text };
    well(
        el().key("sidebar-toggle")
            .size(SIDEBAR_TOGGLE_W, SIDEBAR_TOGGLE_H)
            .center()
            .role("button")
            .label(action)
            .help(format!("{action} ({shortcut})"))
            .focusable(true)
            .no_window_drag()
            .on_press(|s: &mut State| s.toggle_sidebar())
            .child(glyph(&icons::SIDEBAR, 15., icon_color)),
        c,
        8.,
    )
    .hover_fill(c.well_hover)
    .focus_fill(c.well_hover)
    .focus_ring(2., 1.5, c.secondary)
    .cursor(Cursor::Pointer)
}

/// The top chrome band holding the sidebar toggle and surrounding window-drag regions.
/// The toggle sits outside any `.window_drag()` ancestor so every pixel of its hit target
/// toggles cleanly while surrounding chrome remains draggable.
fn chrome_band(s: &State, c: &Colors, lead: f32, top_pad: f32, height: f32) -> El {
    let mut toggle_col = col().w(SIDEBAR_TOGGLE_W).h_full().items_start();
    if top_pad > 0. {
        toggle_col = toggle_col.child(el().w_full().h(top_pad).window_drag());
    }
    toggle_col = toggle_col.child(sidebar_toggle(s, c));
    let bottom_pad = (height - top_pad - SIDEBAR_TOGGLE_H).max(0.);
    if bottom_pad > 0. {
        toggle_col = toggle_col.child(el().w_full().h(bottom_pad).window_drag());
    }

    let mut band = row().key("chrome-band").w_full().h(height).items_start();
    if lead > 0. {
        band = band.child(el().key("chrome-band-lead").w(lead).h_full().window_drag());
    }
    band.child(toggle_col)
        .child(el().key("chrome-band-drag").grow(1.).h_full().window_drag())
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

    // Quiet summary text; the single attention marker lives on the worker that needs you.
    let mut summary = row().gap(8.).items_center();
    if needs_you > 0 {
        let words = format!("{needs_you} need{} your response", if needs_you == 1 { "s" } else { "" });
        summary = summary.child(
            row()
                .key("flight-needs-you")
                .gap(4.)
                .items_center()
                .label(words.clone())
                .help(words)
                .child(glyph(&icons::STATUS_WAITING, 13., c.waiting))
                .child(label(&needs_you.to_string(), META, c.waiting)),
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

    // Header text lines up with the project rows: the list's side padding, the group's
    // 4pt inset and the rows' 8pt padding, inside the same 720pt column.
    let side = if narrow { 6. } else { 24. };
    let mut heading = row()
        .key("flight-heading")
        .w_full()
        .max_w(720.)
        .min_h(48.)
        .px(12.)
        .gap(8.)
        .items_center()
        .child(label("In flight", PAGE_TITLE, c.text));
    if total > 0 {
        heading = heading.child(label(&total.to_string(), META, c.muted));
    }
    heading = heading.child(el().grow(1.)).child(summary);

    let mut top = col()
        .w_full()
        .px(side)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    if narrow {
        top = top.child(row().w_full().max_w(720.).pt(4.).child(open_channels(c)));
    }
    let header = top.child(heading);

    let mut list = col()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .w_full()
        .px(side)
        .pt(if narrow { 8. } else { 14. })
        .pb(24.)
        .gap(12.)
        .items_center()
        .clip_fade_linear(0., 6., 0., 12.)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });

    if let Some(section) = decisions::decision_section(
        &s.decisions,
        &s.catalog,
        c.dark,
        narrow,
        |s: &mut State| &mut s.decisions,
        Some(|s: &mut State, target: &DecisionTarget| s.open_decision(target)),
    ) {
        list = list.child(section);
    }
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
        let selected = s.page == Page::Project(p.id.clone());
        let mut lead = row()
            .key(format!("flight-project/{}", p.id))
            .w_full()
            .min_h(if narrow { 44. } else { 36. })
            .px(8.)
            .gap(9.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .hover_fill(if selected { c.active } else { c.well_hover })
            .cursor(Cursor::Pointer)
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
        // The project shows its own state only when no listed worker already carries it.
        if let Some(state) = p.activity()
            && !active.iter().any(|(_, st)| *st == state)
        {
            lead = lead.child(activity::status_slot(&s.activity, state, 15., 16., c));
        }
        lead = lead.child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted));
        if selected {
            lead = selected_fill(lead, c);
        }

        let mut group = well(col().key(format!("flight-group/{}", p.id)), c, 12.)
            .w_full()
            .max_w(720.)
            .gap(2.)
            .padding(4.)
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
            .h(44.)
            .role("button")
            .label("Open channels")
            .focusable(true)
            .on_press(|s: &mut State| s.sidebar = true)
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
        bot = bot.child(activity::status_slot(&s.activity, state, 13., 16., c));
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
            let time = elapsed_text(s, worker).map(|t| format!(" · {t}")).unwrap_or_default();
            let mut detail = row().w_full().gap(6.).items_center();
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
                .label(format!("{title} · {state} · {provider} · {model}{time}"))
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
                .child(trailing(s, worker, state, c))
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
    s.orb.begin_view(cx.system_reduced_motion());
    s.activity
        .begin_view(cx.is_reduced_motion() || cx.system_reduced_motion());
    s.last_system_dark.set(cx.system_dark());
    let c = s.surfaces.colors(cx.system_dark());
    let width = cx.window_size().0;
    let narrow = s.embedded || width < 720.;
    s.narrow.set(narrow);
    let [top, right, bottom, left] = cx.safe_area();
    // Rune's real window chrome: the macOS traffic lights over the content's leading edge,
    // and the menu bar a full-screen window reveals at the top.
    let lights = cx.titlebar_inset().max(cx.chrome_insets().leading);
    let chrome_top = cx.chrome_insets().top;
    let keyboard = cx.keyboard_inset();
    let rail_width = (width * 0.205).clamp(232., 256.);
    let inset = if narrow { PHONE_INSET } else { INSET };
    let toggle_x = sidebar_toggle_x(left, lights);
    let rail = !narrow && !s.rail_hidden;
    let mut root = row()
        .w_full()
        .grow(1.)
        .min_h(0.)
        .gap(inset)
        .pl(left + if rail { 0. } else { inset })
        .pr(right + inset);
    // The full width an inset panel may take after the rail and outer gaps.
    let content_width = width
        - left
        - right
        - if rail {
            rail_width + 2. * inset
        } else {
            2. * inset
        };
    // A desktop window without the rail (hidden, or too narrow for it) keeps a band across
    // its top for the traffic lights and the sidebar toggle. iOS keeps its safe area.
    let window_band = !s.embedded && !rail;
    let window_size = cx.window_size();
    let frame = |root: El| {
        let mut window = col()
            .w_full()
            .h_full()
            .fill(c.chrome)
            .pt(top + chrome_top + if window_band { 0. } else { inset })
            .pb(bottom.max(keyboard) + inset);
        if window_band {
            window = window.child(chrome_band(s, &c, toggle_x, CHROME_TOP_OFFSET, CHROME_BAND_H));
        }
        window = window.child(root);
        if let Some(menu) = &s.pins.menu
            && let Some(project) = s
                .catalog
                .project_bots
                .iter()
                .find(|ch| ch.id == menu.project_id)
        {
            window = window.child(project_pin::context_menu_overlay(
                menu,
                project,
                s.can_chat,
                s.pins.is_pending(&project.id),
                &c,
                window_size,
                narrow,
                |s: &mut State| {
                    s.pins.close_menu();
                },
                |s: &mut State, id, pinned| {
                    s.set_project_pinned(&id, pinned);
                },
            ));
        }
        window
    };
    if rail || (narrow && s.sidebar) {
        root = root.child(navigation(
            s,
            &c,
            if narrow { content_width } else { rail_width },
            narrow,
            if narrow { 0. } else { toggle_x - left },
        ));
    }
    if narrow && s.sidebar {
        return frame(root);
    }
    if s.work_area {
        let pane = crate::work_area::view(
            s,
            &c,
            narrow,
            |s| &s.work_area_state,
            |s| &mut s.work_area_state,
            |s| &s.browser,
            |s| &mut s.browser,
        );
        return frame(root.child(panel_frame(col().key("work-area-page").grow(1.).min_w(0.).h_full().child(pane), &c)));
    }
    if s.surfaces.is_open() {
        let pane = desktop_surfaces::view(s, |s| &s.surfaces, |s| &mut s.surfaces, &c, narrow);
        return frame(root.child(panel_frame(pane.key("desktop-surface"), &c)));
    }
    if s.in_flight {
        return frame(root.child(flight_view(s, &c, narrow)));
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
            return frame(root.child(project_team(s, p, &c, content_width, narrow)));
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
                .key("open-project")
                .h(if narrow { 44. } else { 28. })
                .shrink()
                .min_w(0.)
                .role("button")
                .label(format!("Open project {}", p.name))
                .focusable(true)
                .on_press(move |s: &mut State| s.open(target.clone()))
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

    // The title takes its own row and may wrap; state and identity follow on a second row.
    // When the column is tight, the role chip goes first so the Team control keeps its room.
    let constrained = narrow || column < 560.;
    let mut heading = row()
        .key("conversation-heading")
        .w_full()
        .min_h(30.)
        .gap(10.)
        .items_start();
    if in_worker {
        let st = worker.map_or("Idle", |w| w.run.display_status());
        heading = heading.child(
            activity::status_slot(&s.activity, st, 16., 24., &c).label(st.to_owned()),
        );
    } else {
        heading = heading.child(mark(s, project, 24., &c));
    }

    let worker_role = worker.and_then(Worker::role);
    let role_tag = if constrained {
        None
    } else if in_worker {
        worker_role.as_deref()
    } else if project.is_some() {
        Some("Project bot")
    } else {
        None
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

    let mut meta = row().key("conversation-meta").w_full().gap(6.).items_center();
    let mut has_meta = false;
    if let Some(role) = role_tag {
        meta = meta.child(role_pill(role, &c));
        has_meta = true;
    }
    if in_worker {
        if let Some(w) = worker {
            meta = meta.child(agent_line(s, w, &c));
            if let Some(time) = elapsed_text(s, w) {
                meta = meta.child(label(&time, CODE_META, c.muted));
            }
            has_meta = true;
        }
    } else if let Some(st) = live_status {
        // Needing a response is an icon here; the drawer below holds the actual prompt.
        meta = meta.child(if Colors::needs_attention(st) {
            status_glyph(st, 15., &c).label(st.to_owned())
        } else {
            status_pill(s, st, &c)
        });
        has_meta = true;
    } else if paused_workers > 0 {
        let text_val = if paused_workers == 1 {
            "1 paused".into()
        } else {
            format!("{paused_workers} paused")
        };
        meta = meta.child(label(&text_val, META, c.paused));
        has_meta = true;
    }

    let mut headings = col()
        .min_w(0.)
        .grow(1.)
        .shrink()
        .gap(3.)
        .pt(3.)
        .items_start()
        .child(label(title, TITLE, c.text).key("conversation-title").w_full().wrap().max_lines(3));
    if has_meta {
        headings = headings.child(meta);
    }

    heading = heading.child(headings);
    if !split && project.is_some() {
        heading = heading.child(capsule(
            row()
                .key("open-team")
                .h(if narrow { 44. } else { 28. })
                .role("button")
                .label("Show project team")
                .focusable(true)
                .on_press(|s: &mut State| s.show_team = true)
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

    // The bottom padding clears the fade, so the last bubble rests fully visible above the
    // composer. Scroll anchoring keeps a reader's place while polling refreshes the history.
    let mut transcript = col()
        .key("transcript")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .pt(20.)
        .pb(36.)
        .px(margin)
        .gap(18.)
        .items_center()
        .clip_fade_linear(0., 8., 0., 14.)
        .scroll(ScrollSpec { stick_bottom: true })
        .scroll_anchor()
        .on_at_bottom_if(|s: &mut State, at| {
            let changed = s.away_from_latest == at;
            s.away_from_latest = !at;
            changed
        });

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
    if s.older.is_some() {
        let loading = s.earlier.is_pending();
        transcript = transcript.child(
            row()
                .key("load-earlier")
                .h(if narrow { 44. } else { 28. })
                .px(12.)
                .gap(6.)
                .items_center()
                .radius(14.)
                .continuous_corners()
                .fill(c.card)
                .hover_fill(c.hover)
                .border_gradient(1., c.edge_top, c.edge)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(if loading { "Loading earlier messages" } else { "Load earlier messages" })
                .focusable(true)
                .disabled(loading)
                .on_press(|s: &mut State| s.load_earlier())
                .child(label(if loading { "Loading…" } else { "Load earlier" }, LABEL, c.secondary)),
        );
    }
    for (index, message) in s.older_messages.iter().chain(&s.messages).enumerate() {
        let Some((speaker, body)) = message.presentation(&s.catalog, assistant) else {
            continue;
        };
        let mine = speaker == "You" && message.role == "user";
        let entry = entry_key(message, index);
        let mut item = col()
            .key(entry.clone())
            .w(column)
            .gap(6.)
            .items_start();
        let handoff = in_worker && message.is_handoff();
        if mine || handoff {
            let foldable = body.chars().count() > 460 || body.lines().count() > 7;
            // Expansion follows the message's identity, so it survives refreshes and prepends.
            let ident = message.id.clone().unwrap_or_else(|| body.to_owned());
            let folded = foldable && !s.expanded_messages.contains(&ident);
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
                // A quiet disclosure under the text. The same keyed control stays focused as it
                // flips, and the bubble's top holds still on screen while the text opens or
                // closes below it.
                let anchor = entry.clone();
                bubble = bubble.child(
                    row()
                        .key(format!("more/{ident}"))
                        .h(if narrow { 44. } else { 24. })
                        .mt(4.)
                        .ml(-6.)
                        .px(6.)
                        .gap(4.)
                        .items_center()
                        .radius(6.)
                        .continuous_corners()
                        .hover_fill(c.hover)
                        .cursor(Cursor::Pointer)
                        .role("button")
                        .label(if folded { "Show full message" } else { "Show less" })
                        .expanded(!folded)
                        .focusable(true)
                        .child(label(if folded { "Show more" } else { "Show less" }, LABEL, c.secondary))
                        .child(glyph(
                            if folded { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_UP },
                            11.,
                            c.muted,
                        ))
                        .on_press_tx(move |s: &mut State, tx| {
                            tx.keep_on_screen(anchor.clone());
                            if !s.expanded_messages.remove(&ident) {
                                s.expanded_messages.insert(ident.clone());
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

    let outgoing = s.outbox.entries(&s.page);
    if !outgoing.is_empty() {
        let mut stack = col().key("outgoing").w(column).gap(12.);
        let mut first_failed_used = false;
        for entry in outgoing {
            let primary_failed = entry.is_failed() && !first_failed_used;
            if primary_failed {
                first_failed_used = true;
            }
            stack = stack.child(outgoing_bubble(
                entry,
                primary_failed,
                &c,
                column,
                bubble_width,
                narrow,
            ));
            rendered_entries += 1;
        }
        transcript = transcript.child(stack);
    }

    let thread_working = activity::active_thread_working(
        &s.page,
        &s.catalog,
        &s.decisions,
        s.activity.coordinator_session(),
    );
    if thread_working {
        let active_elapsed = worker.and_then(|w| elapsed_text(s, w));
        transcript = transcript.child(activity::thread_working_row(
            &s.activity,
            &c,
            column,
            active_elapsed.as_deref(),
        ));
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

    let mut stage = col()
        .key("transcript-stage")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .child(transcript);
    if s.away_from_latest && rendered_entries > 0 {
        stage = stage.child(
            row()
                .pin(Some(0.), None, Some(0.), Some(10.))
                .justify_center()
                .child(
                    row()
                        .key("jump-latest")
                        .h(if narrow { 44. } else { 30. })
                        .px(12.)
                        .gap(6.)
                        .items_center()
                        .radius(15.)
                        .continuous_corners()
                        .fill(c.composer)
                        .hover_fill(c.hover)
                        .border_gradient(1., c.edge_top, c.edge)
                        .shadow(2., 8., c.shadow)
                        .cursor(Cursor::Pointer)
                        .role("button")
                        .label("Jump to latest")
                        .focusable(true)
                        .on_press_tx(|s: &mut State, tx| {
                            s.away_from_latest = false;
                            tx.scroll_to_bottom("transcript");
                        })
                        .child(glyph(&icons::ARROW_DOWN, 12., c.secondary))
                        .child(label("Jump to latest", LABEL, c.text)),
                ),
        );
    }
    let mut body = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .items_center()
        .child(header)
        .child(stage);

    if let Some(error) = &s.history_error {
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

    // Open questions and approvals for this conversation, pinned above the composer.
    let scope = match &s.page {
        Page::Main => Some(DrawerScope::MainChat),
        Page::Worker { thread, .. } => Some(DrawerScope::Thread(thread.clone())),
        Page::Project(_) => project.map(|p| DrawerScope::Project {
            project_id: p.project_id.clone().unwrap_or_else(|| p.id.clone()),
            thread_ids: p
                .thread_id
                .iter()
                .cloned()
                .chain(p.workers.iter().map(|w| w.thread_id.clone()))
                .collect(),
        }),
    };
    if let Some(drawer) = scope.and_then(|scope| {
        decisions::decision_drawer(
            &s.decisions,
            scope,
            column,
            c.dark,
            narrow,
            |s: &mut State| &mut s.decisions,
            Some(|s: &mut State, target: &DecisionTarget| s.open_decision(target)),
        )
    }) {
        body = body.child(col().w_full().px(margin).pt(6.).items_center().child(drawer));
    }

    if !in_worker && (s.page == Page::Main || project.is_some()) || s.steer_target().is_some() {
        if s.can_chat || s.steer_target().is_some() {
            let sending = s.outbox.is_sending(&s.page);
            let ready = !s.editor.text.trim().is_empty()
                && s.editor.text.trim().chars().count() <= 20000;
            let send_icon = if !ready && sending {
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
                        .on_input_key(|_: &mut State, ev, tx| {
                            // The transcript keeps keyboard scrolling while the composer has focus.
                            let pages = match ev.key {
                                Key::PageUp => -1,
                                Key::PageDown => 1,
                                _ => return false,
                            };
                            tx.scroll_page("transcript", pages);
                            true
                        })
                        .on_submit(|s: &mut State, tx| {
                            if s.send() {
                                tx.scroll_to_bottom("transcript");
                            }
                        }),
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
                        .on_press_tx(|s: &mut State, tx| {
                            if s.send() {
                                tx.scroll_to_bottom("transcript");
                            }
                        }),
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

    frame(root.child(panel_frame(body, &c)))
}

/// One optimistic user message from the moment it is sent: plain while traveling or waiting
/// for history confirmation, then with the host's error and Retry / Edit if it failed.
fn outgoing_bubble(
    entry: &outbox::OutboxEntry,
    primary_failed: bool,
    c: &Colors,
    column: f32,
    bubble_width: f32,
    narrow: bool,
) -> El {
    let error = entry.error();
    let bubble = col()
        .max_w(bubble_width)
        .shrink()
        .px(14.)
        .py(9.)
        .corners([16., 16., 6., 16.])
        .continuous_corners()
        .fill(c.raised)
        .border_gradient(1., c.shine, c.raised)
        .child(
            label(&entry.text, BUBBLE_BODY, c.text)
                .wrap_anywhere()
                .max_w(bubble_width - 28.)
                .max_lines(8)
                .selectable(true),
        );
    let mut item = col()
        .key(format!("outgoing/{}", entry.id))
        .w(column)
        .gap(6.)
        .items_end()
        .child(if error.is_some() {
            bubble.layer_opacity(0.7)
        } else {
            bubble
        });
    if let Some(error) = error {
        let retry_key = if primary_failed {
            "retry-send".to_owned()
        } else {
            format!("retry-send/{}", entry.id)
        };
        let edit_key = if primary_failed {
            "edit-failed".to_owned()
        } else {
            format!("edit-failed/{}", entry.id)
        };
        let action = |key: String, name: &'static str, primary: bool| {
            row()
                .key(key)
                .h(if narrow { 44. } else { 26. })
                .px(8.)
                .items_center()
                .radius(7.)
                .continuous_corners()
                .hover_fill(c.hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(name)
                .focusable(true)
                .child(label(
                    name,
                    LABEL,
                    if primary { c.action } else { c.secondary },
                ))
        };
        let retry_id = entry.id.clone();
        let edit_id = entry.id.clone();
        item = item.child(
            row()
                .max_w(bubble_width)
                .gap(4.)
                .items_center()
                .child(glyph(&icons::STATUS_FAILED, 13., c.waiting))
                .child(
                    label(error, META, c.waiting)
                        .shrink()
                        .min_w(0.)
                        .wrap_anywhere(),
                )
                .child(action(retry_key, "Retry", true).on_press(move |s: &mut State| {
                    s.retry_entry(Some(&retry_id));
                }))
                .child(action(edit_key, "Edit", false).on_press(move |s: &mut State| {
                    s.discard_failed_entry(Some(&edit_id));
                })),
        );
    } else if entry.is_sending() {
        item = item.child(label("Sending…", META, c.muted));
    } else if entry.is_queued() {
        item = item.child(label("Queued…", META, c.muted));
    }
    item
}
