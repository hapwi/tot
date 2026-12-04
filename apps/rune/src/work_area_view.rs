//! Rune UI rendering for the native Work area (Launcher, pickers, Project tools, Agent tabs,
//! Simulator actions, and embedded Browser tab) with desktop and narrow-layout support.

use crate::{
    appearance::ThemeColors,
    browser, icons,
    work_area::{
        AgentTab, ChangesScope, PickerKind, ProjectSubView, ProjectTab, SimulatorTab,
        WorkAreaState, WorkTabKind,
    },
    work_area_client::{SimulatorAction, SimulatorSource},
    work_area_project::{code, document::{self, ProjectDocument}, view as project_tools},
};
use rune::{
    Color, Cursor, El, Icon, Key, ScrollSpec, TextStyle, col, el, icon, row, text, text_input,
};

mod chrome;
mod launcher;
mod simulator;
#[cfg(test)]
mod layout_tests;
pub use chrome::{CHROME_BUTTON_H, CHROME_BUTTON_W, CHROME_TAB_H, ChromeButton, ICON_CHANGES, chrome_button};
use launcher::launcher_view;

const TITLE: TextStyle = TextStyle::new(14., 600.).lh(19.);
const SECTION: TextStyle = TextStyle::new(12., 600.).lh(16.);
const TAB_FONT: TextStyle = TextStyle::new(12., 500.).lh(16.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const BODY: TextStyle = TextStyle::new(13., 400.).lh(19.);
const META: TextStyle = TextStyle::new(11.5, 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);

/// Below this pane width the project tools show one view at a time, as narrow windows do.
const COMPACT_PANE_W: f32 = 600.;

thread_local! {
    /// Laid-out widths from the last frame: the Work area body and the tab strip's free space.
    /// The window's `narrow` misses a Work area split beside the conversation, so layouts read
    /// the space they actually got.
    static BODY_W: std::cell::Cell<f32> = const { std::cell::Cell::new(f32::INFINITY) };
    static STRIP_W: std::cell::Cell<f32> = const { std::cell::Cell::new(f32::INFINITY) };
}

fn measured(cell: &'static std::thread::LocalKey<std::cell::Cell<f32>>, w: f32) {
    cell.with(|c| c.set(w));
}

/// Project tools lay out for one pane at a time: a narrow window, or a split pane too slim
/// for a list beside its viewer.
fn compact_pane(wa: &WorkAreaState, narrow: bool) -> bool {
    narrow || (wa.bench.split() && BODY_W.with(|w| w.get()) < COMPACT_PANE_W)
}

/// Each strip tab's widest size: shared out so many tabs truncate their titles instead of
/// running off the strip, but never smaller than an icon, a few letters and the close button.
fn strip_tab_max_w(count: usize, narrow: bool) -> f32 {
    let (min, max) = if narrow { (84., 136.) } else { (96., 200.) };
    let free = STRIP_W.with(|w| w.get()) - 34.;
    if count == 0 || !free.is_finite() {
        return max;
    }
    ((free - 2. * count as f32) / count as f32).clamp(min, max)
}

const ICON_FOLDER: Icon = Icon {
    name: "wa-folder",
    view: 16.0,
    body: r#"<path d="M2.2 4.4A1.2 1.2 0 0 1 3.4 3.2H6.3L7.6 4.7H12.6A1.2 1.2 0 0 1 13.8 5.9V11.6A1.2 1.2 0 0 1 12.6 12.8H3.4A1.2 1.2 0 0 1 2.2 11.6Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>"#,
};
const ICON_FILE: Icon = Icon {
    name: "wa-file",
    view: 16.0,
    body: r#"<path d="M4 2.3H9.3L12.3 5.3V13.7H4Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><path d="M9.1 2.4V5.5H12.2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>"#,
};
const ICON_PHONE: Icon = Icon {
    name: "wa-phone",
    view: 16.0,
    body: r#"<rect x="4.5" y="2" width="7" height="12" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M7.1 11.8H8.9" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>"#,
};
const ICON_BRANCH: Icon = Icon {
    name: "wa-branch",
    view: 16.0,
    body: r#"<circle cx="5" cy="4" r="1.5" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="5" cy="12" r="1.5" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="11.2" cy="6" r="1.5" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M5 5.5V10.5M11.2 7.5C11.2 9.4 9.5 10 5 10" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>"#,
};
pub(crate) const ICON_PLUS: Icon = Icon {
    name: "wa-plus",
    view: 16.0,
    body: r#"<path d="M8 3.5V12.5M3.5 8H12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};
const ICON_CHAT: Icon = Icon {
    name: "wa-chat",
    view: 16.0,
    body: r#"<path d="M3 4.4A1.6 1.6 0 0 1 4.6 2.8H11.4A1.6 1.6 0 0 1 13 4.4V9.4A1.6 1.6 0 0 1 11.4 11H7L4.2 13.2V11H4.6A1.6 1.6 0 0 1 3 9.4Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><path d="M5.6 5.9H10.4M5.6 8H8.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>"#,
};
const ICON_TOOLS: Icon = Icon {
    name: "wa-tools", view: 16.,
    body: r#"<rect x="2.4" y="3" width="11.2" height="10" rx="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.7 6.5h10.6M6.1 6.7v6.1" fill="none" stroke="currentColor" stroke-width="1.25"/>"#,
};
const ICON_EXPAND: Icon = Icon {
    name: "wa-expand",
    view: 16.0,
    body: r#"<path d="M9.5 2.8H13.2V6.5M13.2 2.8L9 7M6.5 13.2H2.8V9.5M2.8 13.2L7 9" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_RESTORE: Icon = Icon {
    name: "wa-restore",
    view: 16.0,
    body: r#"<path d="M13.2 6.5H9.5V2.8M9.5 6.5L13.7 2.3M2.8 9.5H6.5V13.2M6.5 9.5L2.3 13.7" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_CLOSE: Icon = Icon {
    name: "wa-close",
    view: 16.0,
    body: r#"<path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>"#,
};
const ICON_REFRESH: Icon = Icon {
    name: "wa-refresh",
    view: 16.0,
    body: r#"<path d="M12.6 6.2A5 5 0 1 0 13 9.4M12.8 2.9V6.4H9.3" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

const ICON_WRAP: Icon = Icon {
    name: "wa-wrap", view: 16.,
    body: r#"<path d="M2 3.5h12M2 7.5h9a2.5 2.5 0 0 1 0 5H7m2-2-2 2 2 2M2 11.5h2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_COPY: Icon = Icon {
    name: "wa-copy", view: 16.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="5" y="5" width="8.5" height="8.5" rx="1.4"/><path d="M10 3H4.4A1.4 1.4 0 0 0 3 4.4V10"/></g>"#,
};
const ICON_NEW_TAB: Icon = Icon {
    name: "wa-new-tab", view: 16.,
    body: r#"<path d="M7 3H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9M9 3h4v4m0-4L7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_SOURCE: Icon = Icon {
    name: "wa-source", view: 16.,
    body: r#"<path d="M5.5 5 2.5 8l3 3m5-6 3 3-3 3m-1-7-3 8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_PREVIEW: Icon = Icon {
    name: "wa-preview", view: 16.,
    body: r#"<path d="M1.5 8S3.8 4 8 4s6.5 4 6.5 4S12.2 12 8 12 1.5 8 1.5 8Z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/>"#,
};

fn viewer_action<S: 'static>(
    key: &str, label: &str, glyph: &'static Icon, active: bool, c: &ThemeColors,
    press: impl Fn(&mut S, &mut rune::Tx) + 'static,
) -> El {
    let button = header_action(key, label, label.to_owned(), glyph, None, 24., c, press);
    if active { button.fill(c.active) } else { button }
}

fn reference_action<S: 'static>(
    key: &str, path: &str, project: &str, c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let reference = format!("`{path}` in {project}");
    viewer_action(key, "Reference in message", &ICON_CHAT, false, c,
        move |s: &mut S, _| get_mut(s).reference(reference.clone()))
}

fn txt(value: impl Into<String>, font: TextStyle, color: Color) -> El {
    text(value.into()).font(font).color(color)
}

fn chip_button<S: 'static>(
    key: &str,
    label: &str,
    selected: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let mut b = row()
        .key(key)
        .h(26.)
        .px(9.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .role("button")
        .label(label)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .on_press(on_press)
        .child(txt(
            label,
            TAB_FONT,
            if selected { c.text } else { c.secondary },
        ));
    b = if selected {
        b.fill(c.active).border(1., c.edge)
    } else {
        b.hover_fill(c.hover)
    };
    b
}

fn action_button<S: 'static>(
    key: &str,
    label: &str,
    enabled: bool,
    primary: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let fg = if !enabled {
        c.muted
    } else if primary {
        c.on_action
    } else {
        c.text
    };
    let bg = if !enabled {
        c.pill
    } else if primary {
        c.action
    } else {
        c.search
    };
    let b = row()
        .key(key)
        .h(28.)
        .px(10.)
        .gap(6.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .fill(bg)
        .border(1., if primary && enabled { c.action } else { c.edge_soft })
        .role("button")
        .label(label)
        .child(txt(label, TAB_FONT, fg));
    let b = if primary { b } else { crate::desktop_surfaces::ui::inset_control(b, false, !enabled, c) };
    if enabled {
        b.cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(if primary { c.action_top } else { c.well_hover })
            .on_press(on_press)
    } else {
        b
    }
}

/// Top-level Work area view rendered inside the main Rune inset panel. With `chrome_tabs` its
/// tab bar is drawn in the window's chrome band instead ([`chrome_tab_bar`]), never in both.
#[allow(clippy::too_many_arguments)]
pub fn view<S: 'static>(
    state: &S,
    c: &ThemeColors,
    narrow: bool,
    chrome_tabs: bool,
    project_marks: &std::collections::HashMap<String, Option<rune::Image>>,
    get: fn(&S) -> &WorkAreaState,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
    get_browser: fn(&S) -> &browser::Browser,
    get_browser_mut: fn(&mut S) -> &mut browser::Browser,
) -> El {
    let wa = get(state);
    let tab_bar = (!chrome_tabs).then(|| top_tab_bar(wa, get_browser(state), c, narrow, false, get_mut, get_browser_mut));

    let body = if let Some(picker) = wa.picker {
        picker_view(wa, picker, c, narrow, get_mut)
    } else {
        match wa.active_tab() {
            None => launcher_view(wa, project_marks, c, narrow, get_mut),
            Some(tab) => match &tab.kind {
                WorkTabKind::Browser => {
                    browser::view(get_browser(state), get_browser_mut, &live_pages(wa), c)
                }
                WorkTabKind::Project(project) => {
                    project_view(wa, tab.id, project, c, compact_pane(wa, narrow), get_mut)
                }
                WorkTabKind::Record(record) => record_view(tab.id, record, wa, c, get_mut),
                WorkTabKind::File(file) => file_viewer_pane(tab.id, file, c, false, true, get_mut),
                WorkTabKind::Agent(agent) => agent_view(tab.id, agent, c, narrow, get_mut),
                WorkTabKind::Simulator(sim) => simulator_view(tab.id, sim, c, narrow, get_mut),
            },
        }
    };

    col()
        .key("work-area-root")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .children(tab_bar)
        .child(
            el().key("work-area-body")
                .w_full()
                .grow(1.)
                .min_w(0.)
                .min_h(0.)
                .on_layout(|_: &mut S, [_, _, w, _]| measured(&BODY_W, w))
                .child(body),
        )
}

/// Whether the mini chat floats over the Work area (desktop layouts only, as on the web).
pub fn mini_chat_shown(wa: &WorkAreaState, narrow: bool) -> bool {
    wa.mini_chat.open && !narrow && wa.bench.overlay()
}

/// Dev servers detected for open projects, offered on a blank browser page.
fn live_pages(wa: &WorkAreaState) -> Vec<browser::LivePage> {
    let mut pages: Vec<browser::LivePage> = wa.project_jobs.live_pages.iter()
        .filter(|page| reqwest::Url::parse(&page.url).ok().is_some_and(|url| matches!(url.scheme(), "http" | "https")))
        .map(|page| browser::LivePage { title: page.name.clone(), url: page.url.clone() })
        .collect();
    for tab in &wa.tabs {
        if let WorkTabKind::Project(p) = &tab.kind {
            for srv in &p.servers {
                if !pages.iter().any(|l| l.url == srv.url) {
                    let title = if srv.title.trim().is_empty() {
                        format!("{} :{}", p.project_title, srv.port)
                    } else {
                        srv.title.clone()
                    };
                    pages.push(browser::LivePage { title, url: srv.url.clone() });
                }
            }
        }
    }
    pages
}

#[allow(clippy::too_many_arguments)]
fn strip_tab<S: 'static>(
    key: String,
    title: &str,
    glyph: &'static Icon,
    selected: bool,
    busy: bool,
    max_w: f32,
    height: f32,
    c: &ThemeColors,
    select: impl Fn(&mut S) + 'static,
    close: impl Fn(&mut S) + 'static,
) -> El {
    let fg = if selected { c.text } else { c.secondary };
    let close = std::rc::Rc::new(close);
    let close_from_key = close.clone();
    let pill = row()
        .key(&key)
        .min_w(0.)
        .max_w(max_w)
        .h(height)
        .pl(9.)
        .pr(4.)
        .gap(6.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("tab")
        .label(title)
        .help(title)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .no_window_drag()
        .focus_ring(1., 0., c.secondary)
        .on_press(select)
        .on_key(move |s: &mut S, ev, _| {
            if ev.key != rune::Key::Delete {
                return false;
            }
            close_from_key(s);
            true
        })
        .child(icon(glyph, 13.).color(if busy { c.working } else if selected { c.text } else { c.muted }))
        .child(txt(title, TAB_FONT, fg).truncate().grow(1.).shrink().min_w(0.))
        .child(
            el().key(&format!("{key}-close"))
                .size(20., 20.)
                .center()
                .radius(6.)
                .role("button")
                .label("Close tab")
                .cursor(Cursor::Pointer)
                .hover_fill(c.well_hover)
                .on_press(move |s: &mut S| close(s))
                .child(icon(&icons::CLEAR, 10.).color(c.muted)),
        );
    if selected {
        pill.fill(c.raised).border_gradient(1., c.edge_top, c.edge_soft)
    } else {
        pill.hover_fill(c.hover)
    }
}

#[allow(clippy::too_many_arguments)]
fn header_action<S: 'static>(
    key: &str,
    label: &str,
    help: String,
    glyph: &'static Icon,
    pressed: Option<bool>,
    size: f32,
    c: &ThemeColors,
    press: impl Fn(&mut S, &mut rune::Tx) + 'static,
) -> El {
    let on = pressed == Some(true);
    let mut b = el()
        .key(key)
        .size(size, size)
        .center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(label)
        .help(help)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .no_window_drag()
        .focus_ring(1., 0., c.secondary)
        .on_press_tx(press)
        .child(crate::icons::steady(glyph, 15., if on { c.text } else { c.secondary }));
    if let Some(p) = pressed {
        b = b.expanded(p);
    }
    if on { b.fill(c.active) } else { b.hover_fill(c.hover) }
}

/// The Work area's tab bar sized for the window's chrome band, where it shares the traffic
/// lights' centreline; the workspace frame places it and passes `chrome_tabs` to [`view`].
pub fn chrome_tab_bar<S: 'static>(
    state: &S,
    c: &ThemeColors,
    narrow: bool,
    get: fn(&S) -> &WorkAreaState,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
    get_browser: fn(&S) -> &browser::Browser,
    get_browser_mut: fn(&mut S) -> &mut browser::Browser,
) -> El {
    top_tab_bar(get(state), get_browser(state), c, narrow, true, get_mut, get_browser_mut)
}

/// One chronological strip for both pages and tools, with a dedicated trailing browser add button.
fn top_tab_bar<S: 'static>(
    wa: &WorkAreaState,
    b: &browser::Browser,
    c: &ThemeColors,
    narrow: bool,
    chrome: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
    get_browser_mut: fn(&mut S) -> &mut browser::Browser,
) -> El {
    let height = if chrome { CHROME_TAB_H } else { 30. };
    let pill_height = height - 4.;
    let mut strip = row()
        .role("tablist")
        .gap(2.)
        .items_center();
    let stops = super::work_area::stops(wa, b);
    let tab_count = stops.len();
    let tab_w = strip_tab_max_w(tab_count, narrow);
    for stop in stops {
        match stop {
            super::work_area::Stop::Page(i, p) => {
                let (pages, active) = b.pages();
                if let Some(page) = pages.get(p) {
                    strip = strip.child(strip_tab(
                        format!("work-area-page-{}", page.id),
                        &page.label(),
                        if page.bot_controlled() { &icons::SPARK } else { &browser::GLOBE },
                        wa.active == Some(i) && wa.picker.is_none() && p == active,
                        page.loading && !page.blank(),
                        tab_w,
                        pill_height,
                        c,
                        move |s: &mut S| {
                            get_browser_mut(s).select(p);
                            get_mut(s).show_browser();
                        },
                        move |s: &mut S| {
                            let browser = get_browser_mut(s);
                            browser.close_tab(p);
                            if browser.pages().0.is_empty() {
                                browser::take_emptied();
                                let wa = get_mut(s);
                                if let Some(slot) = wa.browser_slot() {
                                    wa.close_tab(slot);
                                }
                            }
                        },
                    ));
                }
            }
            super::work_area::Stop::Tab(i) => {
                let tab = &wa.tabs[i];
                let glyph = match &tab.kind {
                    WorkTabKind::Project(_) => &ICON_FOLDER,
                    WorkTabKind::File(_) | WorkTabKind::Record(_) => &ICON_FILE,
                    WorkTabKind::Agent(_) => &icons::IN_FLIGHT,
                    WorkTabKind::Simulator(_) => &ICON_PHONE,
                    WorkTabKind::Browser => continue,
                };
                strip = strip.child(strip_tab(
                    format!("work-area-tab-{}", tab.id), &tab.title(), glyph,
                    wa.active == Some(i) && wa.picker.is_none(), false, tab_w, pill_height, c,
                    move |s: &mut S| get_mut(s).select_tab(i),
                    move |s: &mut S| get_mut(s).close_tab(i),
                ));
            }
        }
    }

    let launcher_selected = wa.active.is_none() && wa.picker.is_none();
    // With no tabs the add button stands alone as one square frame; beside tabs it sits inside
    // the strip's well, inset by the same 2 pt as the tabs.
    let add_size = if tab_count == 0 { height } else { pill_height };
    let add = el()
        .key("work-area-add")
        .size(add_size, add_size)
        .center()
        .radius(if tab_count == 0 { 10. } else { 8. })
        .continuous_corners()
        .role("button")
        .label("New browser tab")
        .help("New browser tab")
        .cursor(Cursor::Pointer)
        .focusable(true)
        .no_window_drag()
        .focus_ring(1., 0., c.secondary)
        .on_press(move |s: &mut S| get_mut(s).open_browser())
        .child(icon(&ICON_PLUS, 14.).color(c.secondary));
    let add = if tab_count == 0 {
        add.fill(c.well).border_gradient(1., c.well_top, c.well_rim).hover_fill(c.well_hover)
    } else {
        add.hover_fill(c.hover)
    };

    let reveal = super::work_area::active_strip_key(wa, b).map(|key| {
        el().key(format!("reveal-{key}")).size(0., 0.).absolute(0., 0.)
            .on_mount(move |_: &mut S, tx| tx.scroll_into_view_in("work-area-strip", &key))
    });
    let well = if tab_count == 0 {
        add
    } else {
        row().h(height).min_w(0.).shrink().padding(2.).gap(2.).items_center().radius(10.)
            .continuous_corners().fill(c.well).border_gradient(1., c.well_top, c.well_rim)
            .child(el().key("work-area-strip").h(pill_height).min_w(0.).shrink().scroll_x().scroll_edge_fade(12.)
                .child(strip).children(reveal))
            .child(add)
    };
    let tabs = row().grow(1.).min_w(0.).items_center()
        .child(well)
        .on_layout(|_: &mut S, [_, _, w, _]| measured(&STRIP_W, w));
    let bar = row().key("work-area-tabs").w_full().gap(6.).items_center().child(tabs);
    let bar = if chrome {
        bar
    } else {
        bar.min_h(44.).px(8.).py(7.).border_sides([0., 0., 1., 0.], c.edge_soft)
    };
    let mut actions = row().key("work-area-actions").gap(2.).items_center();
    actions = actions.child(header_action("work-area-tools", "Open tools", "Open Project, Agent tabs, or Simulator".into(),
        &ICON_TOOLS, Some(launcher_selected), height, c, move |s: &mut S, _| get_mut(s).show_launcher()));
    // Shown while the Work area fills the panel, as the web header's message toggle.
    if !narrow && wa.bench.overlay() {
        let open = wa.mini_chat.open;
        let label = if open { "Hide mini chat" } else { "Show mini chat" };
        let shortcut = if cfg!(target_os = "macos") { "⌘M" } else { "Ctrl+M" };
        actions = actions.child(header_action(
            "work-area-mini-chat-toggle",
            label,
            format!("{label} ({shortcut})"),
            &ICON_CHAT,
            Some(open),
            height,
            c,
            move |s: &mut S, _| get_mut(s).mini_chat.toggle(),
        ));
    }
    if wa.bench.wide.get() {
        let expanded = wa.bench.expanded;
        let label = if expanded { "Restore beside the conversation" } else { "Expand over the conversation" };
        let verb = if expanded { "Restore" } else { "Expand" };
        let shortcut = if cfg!(target_os = "macos") { "⌘⇧B" } else { "Ctrl+Shift+B" };
        actions = actions.child(header_action(
            "work-area-size-toggle",
            label,
            format!("{verb} work area ({shortcut})"),
            if expanded { &ICON_RESTORE } else { &ICON_EXPAND },
            None,
            height,
            c,
            move |s: &mut S, _| {
                get_mut(s).toggle_expanded();
            },
        ));
    }
    // Always available, split or expanded: the sidebar row and the shortcut also toggle it.
    let shortcut = if cfg!(target_os = "macos") { "⌘E" } else { "Ctrl+E" };
    actions = actions.child(header_action(
        "work-area-close",
        "Close work area",
        format!("Close work area ({shortcut})"),
        &ICON_CLOSE,
        None,
        height,
        c,
        move |s: &mut S, _| get_mut(s).request_close(),
    ));
    bar.child(actions)
}

fn picker_view<S: 'static>(
    wa: &WorkAreaState,
    kind: PickerKind,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let title = match kind {
        PickerKind::Project => "Choose project",
        PickerKind::Branch => "Choose branch or workspace",
        PickerKind::Agent => "Open agent tab",
    };
    let filter_text = wa.picker_filter.text.trim().to_lowercase();

    let header = row()
        .w_full()
        .px(12.)
        .py(10.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(txt(title, TITLE, c.text).grow(1.).min_w(0.))
        .child(action_button("picker-close", "Close", true, false, c, move |s: &mut S| {
            get_mut(s).close_picker();
        }));

    let search = row()
        .w_full()
        .px(12.)
        .py(8.)
        .child(
            row()
                .w_full()
                .h(32.)
                .px(10.)
                .gap(6.)
                .items_center()
                .radius(8.)
                .fill(c.search)
                .border(1., c.edge_soft)
                .child(icon(&icons::SEARCH, 13.).color(c.muted))
                .child(
                    text_input(&wa.picker_filter, BODY)
                        .single_line()
                        .key("work-area-picker-filter")
                        .grow(1.)
                        .min_w(0.)
                        .color(c.text)
                        .label("Filter")
                        .placeholder("Filter…", c.muted)
                        .on_edit(move |s: &mut S| &mut get_mut(s).picker_filter),
                ),
        );

    let mut list = col()
        .key("work-area-picker-list")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .px(if narrow { 8. } else { 12. })
        .py(6.)
        .gap(4.)
        .scroll(ScrollSpec::default());

    match kind {
        PickerKind::Project => {
            let projects: Vec<_> = wa
                .available_projects()
                .into_iter()
                .filter(|p| {
                    filter_text.is_empty() || p.title.to_lowercase().contains(&filter_text)
                })
                .collect();
            if projects.is_empty() {
                list = list.child(
                    el().padding(16.).child(txt(
                        wa.projects_error
                            .as_deref()
                            .unwrap_or("No matching projects available."),
                        BODY,
                        c.muted,
                    )),
                );
            } else {
                for p in projects {
                    let pid = p.id.clone();
                    let title = p.title.clone();
                    let subtitle = p.workspace_root.clone().unwrap_or_default();
                    let press_title = title.clone();
                    list = list.child(
                        row()
                            .key(&format!("pick-project-{}", p.id))
                            .w_full()
                            .min_h(40.)
                            .px(10.)
                            .py(6.)
                            .gap(8.)
                            .items_center()
                            .radius(8.)
                            .role("button")
                            .label(&title)
                            .cursor(Cursor::Pointer)
                            .focusable(true)
                            .hover_fill(c.hover)
                            .on_press(move |s: &mut S| get_mut(s).open_project(&pid, &press_title))
                            .child(icon(&ICON_FOLDER, 14.).color(c.secondary))
                            .child(
                                col()
                                    .grow(1.)
                                    .min_w(0.)
                                    .gap(1.)
                                    .child(txt(&title, LABEL, c.text).single_line())
                                    .child(if subtitle.is_empty() {
                                        el()
                                    } else {
                                        txt(&subtitle, META, c.muted).single_line()
                                    }),
                            ),
                    );
                }
            }
        }
        PickerKind::Branch => {
            let active_project = wa.active_tab().and_then(|t| match &t.kind {
                WorkTabKind::Project(p) => Some((t.id, p.as_ref())),
                _ => None,
            });
            if let Some((tab_id, p)) = active_project {
                if p.targets_loading {
                    list = list.child(
                        el().padding(16.)
                            .child(txt("Loading branches and worktrees…", BODY, c.muted)),
                    );
                } else if let Some(err) = &p.targets_error {
                    list = list.child(
                        col()
                            .padding(16.)
                            .gap(8.)
                            .child(txt(err, BODY, c.status("Failed")))
                            .child(action_button(
                                "retry-targets",
                                "Retry",
                                true,
                                false,
                                c,
                                move |s: &mut S| get_mut(s).load_targets(tab_id),
                            )),
                    );
                } else {
                    let targets: Vec<_> = p
                        .targets
                        .iter()
                        .filter(|t| {
                            filter_text.is_empty()
                                || t.branch.to_lowercase().contains(&filter_text)
                                || t.title.to_lowercase().contains(&filter_text)
                        })
                        .collect();
                    if targets.is_empty() {
                        list = list.child(
                            el().padding(16.)
                                .child(txt("No matching branches or worktrees.", BODY, c.muted)),
                        );
                    }
                    for t in targets {
                        let tid = t.id.clone();
                        let selected = p.target == t.id;
                        let branch_label = if t.branch.is_empty() {
                            t.title.clone()
                        } else {
                            t.branch.clone()
                        };
                        let detail = if t.kind == "thread" {
                            format!("Agent worktree · {}", t.title)
                        } else {
                            "Project checkout".into()
                        };
                        let mut item = row()
                            .key(&format!("pick-target-{}", t.id))
                            .w_full()
                            .min_h(42.)
                            .px(10.)
                            .py(6.)
                            .gap(8.)
                            .items_center()
                            .radius(8.)
                            .role("button")
                            .label(&branch_label)
                            .cursor(Cursor::Pointer)
                            .focusable(true)
                            .on_press(move |s: &mut S| get_mut(s).select_target(&tid))
                            .child(icon(&ICON_BRANCH, 14.).color(if selected { c.action } else { c.secondary }))
                            .child(
                                col()
                                    .grow(1.)
                                    .min_w(0.)
                                    .gap(1.)
                                    .child(txt(&branch_label, LABEL, c.text).single_line())
                                    .child(txt(&detail, META, c.muted).single_line()),
                            );
                        item = if selected {
                            item.fill(c.active).border(1., c.edge_soft)
                        } else {
                            item.hover_fill(c.hover)
                        };
                        list = list.child(item);
                    }
                }
            }
        }
        PickerKind::Agent => {
            let agents: Vec<_> = wa
                .catalog_agents
                .iter()
                .filter(|a| {
                    filter_text.is_empty()
                        || a.title.to_lowercase().contains(&filter_text)
                        || a.project_name.to_lowercase().contains(&filter_text)
                        || a.status.to_lowercase().contains(&filter_text)
                })
                .collect();
            if agents.is_empty() {
                let headline = if wa.catalog_agents.is_empty() { "No project workers yet" } else { "No matching workers" };
                list = list.child(
                    col().key("pick-agent-empty").w_full().padding(16.)
                        .child(txt(headline, LABEL, c.secondary).wrap().w_full()),
                );
            } else {
                list = list.child(
                    txt(
                        format!("{} worker{}", agents.len(), if agents.len() == 1 { "" } else { "s" }),
                        META,
                        c.muted,
                    )
                    .key("pick-agent-count")
                    .px(10.)
                    .pb(2.),
                );
                for a in agents {
                    let cand = a.clone();
                    let hide_id = a.thread_id.clone();
                    let detail = match &a.role {
                        Some(role) => format!("{} · {}", a.project_name, role),
                        None => a.project_name.clone(),
                    };
                    let status = a.attention.as_deref().unwrap_or(&a.status);
                    let status_pill = el()
                        .px(7.)
                        .py(1.)
                        .radius(6.)
                        .fill(c.status_bg(status))
                        .child(txt(status, BADGE, c.status(status)).single_line());
                    let hide = el()
                        .key(format!("pick-agent-hide-{}", a.thread_id))
                        .size(26., 26.)
                        .center()
                        .radius(7.)
                        .role("button")
                        .label(format!("Hide {} from list", a.title))
                        .help("Hide from list. The worker keeps running.")
                        .cursor(Cursor::Pointer)
                        .focusable(true)
                        .focus_ring(1., 0., c.secondary)
                        .hover_fill(c.well_hover)
                        .on_press(move |s: &mut S| get_mut(s).hide_agent_from_picker(&hide_id))
                        .child(icon(&icons::CLEAR, 10.).color(c.muted));
                    list = list.child(
                        row()
                            .key(&format!("pick-agent-{}", a.thread_id))
                            .w_full()
                            .min_h(44.)
                            .pl(10.)
                            .pr(6.)
                            .py(6.)
                            .gap(8.)
                            .items_center()
                            .radius(8.)
                            .hover_fill(c.hover)
                            .child(
                                row()
                                    .key(format!("pick-agent-open-{}", a.thread_id))
                                    .grow(1.)
                                    .min_w(0.)
                                    .gap(8.)
                                    .items_center()
                                    .role("button")
                                    .label(format!("Open {}, {}", a.title, status))
                                    .cursor(Cursor::Pointer)
                                    .focusable(true)
                                    .focus_ring(1., 0., c.secondary)
                                    .on_press(move |s: &mut S| get_mut(s).open_agent(&cand))
                                    .child(icon(&icons::IN_FLIGHT, 14.).color(c.status(status)))
                                    .child(
                                        col()
                                            .grow(1.)
                                            .min_w(0.)
                                            .gap(1.)
                                            .child(txt(&a.title, LABEL, c.text).truncate().help(a.title.clone()))
                                            .child(txt(&detail, META, c.muted).truncate()),
                                    )
                                    .child(status_pill),
                            )
                            .child(hide),
                    );
                }
            }
        }
    }

    col()
        .key("work-area-picker")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(search)
        .child(list)
}

pub(crate) fn project_tabs<S: 'static, T: Copy + Eq + 'static, const N: usize>(
    key: &str, label: &str, choices: [(T, String, String); N], current: T, c: &ThemeColors,
    select: impl Fn(&mut S, T) + 'static,
) -> El {
    use rune_kit::headless::{Tabs, TabItem};
    let mut tabs = Tabs::new(key).label(label)
        .selected(choices.iter().position(|(value, _, _)| *value == current).unwrap_or(0))
        .tablist(row().flex_wrap().min_w(0.).gap(2.).padding(3.).radius(10.)
            .fill(c.well).border_gradient(1., c.well_top, c.well_rim));
    for (value, id, name) in &choices {
        let selected = *value == current;
        let face = row().min_h(28.).px(8.).center().radius(7.).cursor(Cursor::Pointer)
            .child(txt(name, TAB_FONT, if selected { c.text } else { c.secondary }).key(id.clone()));
        tabs = tabs.tab(TabItem::new(id.clone(), name.clone()).trigger(if selected {
            face.fill(c.active).border_gradient(1., c.edge_top, c.edge)
        } else { face.hover_fill(c.hover) }));
    }
    tabs.on_select(move |s: &mut S, index, _| select(s, choices[index].0)).build_parts().0
}

fn project_view<S: 'static>(
    wa: &WorkAreaState,
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut project_info = row().w_full().flex_wrap().gap(6.).items_center()
        .child(chip_button("work-area-project-picker-btn", &p.project_title, false, c,
            move |s: &mut S| get_mut(s).open_picker(PickerKind::Project))
            .label(format!("Project: {}", p.project_title)));

    if matches!(p.view, ProjectSubView::Files | ProjectSubView::Changes | ProjectSubView::Changelog) {
        let branch = p.active_target_label();
        project_info = project_info.child(chip_button("work-area-branch-picker-btn", &branch, false, c,
            move |s: &mut S| get_mut(s).open_picker(PickerKind::Branch))
            .label(format!("Workspace: {branch}")));
    }
    let dev_links = project_tools::dev_link_buttons(wa, &p.project_id, c, get_mut);
    if dev_links.is_empty() {
        for srv in &p.servers {
            let url = srv.url.clone();
            project_info = project_info.child(chip_button(
                &format!("dev-server-{}", srv.port),
                &format!(":{}", srv.port),
                false,
                c,
                move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
            ));
        }
    } else {
        for link in dev_links {
            project_info = project_info.child(link);
        }
    }

    let sub_tabs = project_tabs("work-area-project-subtabs", "Project views", [
        (ProjectSubView::Brief, "subtab-brief"), (ProjectSubView::Files, "subtab-files"),
        (ProjectSubView::Changes, "subtab-changes"), (ProjectSubView::Changelog, "subtab-changelog"),
        (ProjectSubView::PullRequests, "subtab-pull-requests"),
    ].map(|(v, id)| (v, id.into(), v.label().into())), p.view, c,
        move |s: &mut S, view| get_mut(s).set_project_view(tab_id, view));
    let header = col().key("work-area-project-header").w_full().items_start().px(4.).py(6.).gap(6.)
        .border_sides([0., 0., 1., 0.], c.edge_soft).child(project_info).child(sub_tabs);

    let body = match p.view {
        ProjectSubView::Brief => project_tools::brief_view(tab_id, p, c, narrow, get_mut),
        ProjectSubView::Files => files_view(tab_id, p, c, narrow, get_mut),
        ProjectSubView::Changes => changes_view(tab_id, p, c, narrow, get_mut),
        ProjectSubView::Changelog => changelog_view(tab_id, p, c, narrow, get_mut),
        ProjectSubView::PullRequests => project_tools::pull_requests_view(
            tab_id, p, wa.capabilities.as_ref().is_none_or(|caps| caps.pull_requests), c, narrow, get_mut,
        ),
    };

    col()
        .key(&format!("project-surface-{}", p.project_id))
        .padding(if narrow { 6. } else { 12. }).gap(6.)
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(el().w_full().grow(1.).min_w(0.).min_h(0.).radius(10.).clip_rounded(10.)
            .fill(c.well).border_gradient(1., c.well_top, c.well_rim).child(body))
}

fn files_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let list_pane = files_list_pane(tab_id, p, c, narrow, get_mut);
    let viewer_pane = file_viewer_pane(tab_id, p, c, narrow, false, get_mut);

    if narrow {
        if p.selected_file.is_some() {
            viewer_pane
        } else {
            list_pane
        }
    } else {
        row()
            .key("work-area-files-split")
            .w_full()
            .h_full()
            .min_w(0.)
            .min_h(0.)
            .child(
                el().w(240.)
                    .h_full()
                    .min_h(0.)
                    .border_sides([0., 1., 0., 0.], c.edge_soft)
                    .child(list_pane),
            )
            .child(el().grow(1.).min_w(0.).h_full().min_h(0.).child(viewer_pane))
    }
}

fn files_list_pane<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    _narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut crumbs = row()
        .key("files-breadcrumbs")
        .w_full()
        .px(8.)
        .py(6.)
        .gap(4.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(chip_button("crumb-root", "Root", p.path.is_empty(), c, move |s: &mut S| {
            get_mut(s).load_files(tab_id, "");
        }));

    let parent = (!p.path.is_empty()).then(|| {
        p.path.rsplit_once('/').map_or("", |(head, _)| head).to_owned()
    });
    if let Some(parent) = parent.clone() {
        crumbs = crumbs.child(chip_button("crumb-up", "Up", false, c, move |s: &mut S| {
            get_mut(s).load_files(tab_id, &parent);
        }));
        crumbs = crumbs.child(
            txt(&p.path, META, c.muted)
                .truncate_head()
                .help(p.path.clone())
                .grow(1.)
                .min_w(0.),
        );
    } else {
        crumbs = crumbs.child(el().grow(1.));
    }

    let current_path = p.path.clone();
    crumbs = crumbs.child(
        el().key("files-refresh")
            .size(24., 24.)
            .center()
            .radius(6.)
            .role("button")
            .label("Refresh files")
            .cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(c.hover)
            .on_press(move |s: &mut S| get_mut(s).load_files(tab_id, &current_path))
            .child(icon(&ICON_REFRESH, 12.5).color(c.muted)),
    );

    let mut list = col()
        .key("files-list")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .px(6.)
        .py(6.)
        .gap(2.)
        .role("list")
        .label("Project files")
        .focus_group()
        .on_key(move |s: &mut S, event, tx| {
            let go_up = matches!(event.key, Key::Backspace) && !event.mods.alt
                || matches!(event.key, Key::Up) && event.mods.alt;
            if !go_up || event.mods.cmd || event.mods.ctrl || event.mods.shift {
                return false;
            }
            let Some(parent) = parent.as_deref() else { return false };
            if !tx.key_repeat() {
                get_mut(s).load_files(tab_id, parent);
                tx.focus_when_shown("files-refresh", true);
            }
            true
        })
        .scroll(ScrollSpec::default());

    if p.files_loading && p.entries.is_empty() {
        list = list.child(el().padding(12.).child(txt("Loading files…", BODY, c.muted)));
    } else if let Some(err) = &p.files_error {
        list = list.child(el().padding(12.).child(txt(err, BODY, c.status("Failed"))));
    } else if p.entries.is_empty() {
        list = list.child(el().padding(12.).child(txt("This directory is empty.", BODY, c.muted)));
    } else {
        for entry in &p.entries {
            let is_dir = entry.kind == "directory";
            let selected = p.selected_file.as_deref() == Some(entry.path.as_str());
            let target_path = entry.path.clone();
            let mut item = row()
                .key(&format!("file-entry-{}", entry.path))
                .w_full()
                .min_h(30.)
                .px(8.)
                .gap(7.)
                .items_center()
                .radius(6.)
                .role("button")
                .label(&entry.name)
                .cursor(Cursor::Pointer)
                .focusable(true)
                .focus_selected(selected)
                .focus_ring(1., 0., c.secondary)
                .on_press(move |s: &mut S| {
                    let wa = get_mut(s);
                    if is_dir {
                        wa.load_files(tab_id, &target_path);
                    } else {
                        wa.open_file(tab_id, &target_path);
                    }
                })
                .child(icon(
                    if is_dir { &ICON_FOLDER } else { &ICON_FILE },
                    13.,
                ).color(if is_dir { c.action } else { c.muted }))
                .child(
                    txt(&entry.name, BODY, if selected { c.text } else { c.secondary })
                        .truncate_middle()
                        .help(entry.name.clone())
                        .grow(1.)
                        .min_w(0.),
                );
            if !is_dir {
                let key_path = entry.path.clone();
                let mouse_path = key_path.clone();
                item = item
                    .on_key(move |s: &mut S, event, tx| {
                        if event.key != Key::Enter || !(event.mods.cmd || event.mods.ctrl) {
                            return false;
                        }
                        if !tx.key_repeat() {
                            get_mut(s).open_file_tab(tab_id, &key_path);
                        }
                        true
                    })
                    .on_middle_press(move |s: &mut S, _| {
                        get_mut(s).open_file_tab(tab_id, &mouse_path);
                    });
            }
            item = if selected {
                item.fill(c.active)
            } else {
                item.hover_fill(c.hover)
            };
            list = list.child(item);
        }
        if p.entries_truncated {
            list = list.child(
                el().px(8.)
                    .py(6.)
                    .child(txt("Showing first 500 entries.", META, c.muted)),
            );
        }
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(crumbs)
        .child(list)
}

fn file_viewer_pane<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    standalone: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let Some(selected_path) = &p.selected_file else {
        return el()
            .key("file-viewer-empty")
            .w_full()
            .h_full()
            .center()
            .padding(24.)
            .child(txt("Select a file to inspect its contents.", BODY, c.muted));
    };

    let is_md = document::is_markdown(selected_path);
    let render_markdown = is_md && p.render_markdown;
    let mut header = row()
        .key("file-viewer-header")
        .w_full()
        .px(10.)
        .py(6.)
        .gap(6.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft);

    if narrow && !standalone {
        header = header.child(viewer_action("file-back-to-list", "Back to files", &icons::CHEVRON_LEFT, false, c,
            move |s: &mut S, _| get_mut(s).clear_selected_file(tab_id)));
    }
    header = header.child(txt(selected_path, LABEL, c.text)
        .key("file-viewer-path").truncate_head().help(selected_path.clone())
        .grow(1.).shrink().min_w(0.));
    let mut actions = row().key("file-viewer-actions").gap(2.).items_center();
    if is_md {
        let (label, glyph) = if render_markdown { ("Show source", &ICON_SOURCE) } else { ("Show preview", &ICON_PREVIEW) };
        actions = actions.child(viewer_action("file-toggle-md", label, glyph, false, c,
            move |s: &mut S, _| get_mut(s).toggle_markdown(tab_id)));
    }
    if !render_markdown {
        let label = if p.wrap_lines { "Turn line wrap off" } else { "Turn line wrap on" };
        actions = actions.child(viewer_action("file-toggle-wrap", label, &ICON_WRAP, p.wrap_lines, c,
            move |s: &mut S, _| get_mut(s).toggle_wrap(tab_id)));
    }
    if !standalone {
        let path = selected_path.clone();
        actions = actions.child(viewer_action("file-open-new-tab", "Open in new tab", &ICON_NEW_TAB, false, c,
            move |s: &mut S, _| get_mut(s).open_file_tab(tab_id, &path)));
    }
    actions = actions.child(reference_action("file-reference", selected_path, &p.project_title, c, get_mut));
    if let Some(content) = p.file_content.as_ref().and_then(|file| file.text.clone()) {
        actions = actions.child(viewer_action("file-copy", "Copy file", &ICON_COPY, false, c,
            move |_: &mut S, tx| tx.copy(content.clone())));
    }
    let reload_path = selected_path.clone();
    actions = actions.child(viewer_action("file-viewer-refresh", "Refresh file", &ICON_REFRESH, false, c,
        move |s: &mut S, _| get_mut(s).open_file(tab_id, &reload_path)));
    let header = header.child(actions);

    let body = col()
        .key("file-viewer-body")
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .padding(12.)
        .gap(6.);
    let mut body = if render_markdown || p.wrap_lines {
        body.scroll(ScrollSpec::default())
    } else {
        body.scroll_xy()
    };

    if p.file_loading && p.file_content.is_none() {
        body = body.child(txt("Loading file…", BODY, c.muted));
    } else if let Some(err) = &p.file_error {
        body = body.child(txt(err, BODY, c.status("Failed")));
    } else if let Some(file) = &p.file_content {
        if file.truncated {
            body = body.child(txt(
                "This file was truncated to the 1 MiB host preview limit.",
                META,
                c.waiting,
            ));
        }
        match file.kind.as_str() {
            "text" => {
                let text_body = file.text.as_deref().unwrap_or("");
                if render_markdown {
                    let style = rune_kit::MarkdownStyle::neutral(c.dark);
                    let images = p.extra.document.images.clone();
                    let image_file = selected_path.clone();
                    let link_file = selected_path.clone();
                    body = body.child(
                        rune_kit::Markdown::new(p.extra.document.markdown.as_deref().unwrap_or(text_body))
                            .wrap_anywhere(true).autolink(true)
                            .selectable(true)
                            .images(move |src| ProjectDocument::image(&images, &image_file, src))
                            .on_link(move |s: &mut S, href| {
                                let wa = get_mut(s);
                                if let Some((path, line)) = document::file_link(&link_file, href) {
                                    wa.open_project_file_link(tab_id, &path, line);
                                } else if crate::browser_engine::allowed(href) {
                                    wa.request_open_url_in_browser(href.to_owned());
                                }
                            })
                            .render(&style)
                            .w_full(),
                    );
                } else {
                    body = body.child(code::source::<S>(
                        selected_path, text_body, p.wrap_lines, p.extra.document.line, c,
                    ));
                }
            }
            "image" => {
                if let Some(image) = &p.file_image {
                    body = body.child(
                        el().w_full().max_w(640.).h(320.)
                            .radius(8.)
                            .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                    );
                } else if let Some(error) = &p.file_image_error {
                    body = body.child(txt(error, BODY, c.muted));
                } else {
                    body = body.child(txt(
                        format!(
                            "Image file ({}, {} bytes).",
                            file.mime_type.as_deref().unwrap_or("image"),
                            file.size_bytes
                        ),
                        BODY,
                        c.muted,
                    ));
                }
            }
            _ => {
                body = body.child(txt(
                    format!(
                        "Binary or unsupported file ({} bytes) cannot be previewed as text.",
                        file.size_bytes
                    ),
                    BODY,
                    c.muted,
                ));
            }
        }
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(body)
}

fn changes_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut controls = row()
        .key("changes-controls")
        .w_full()
        .px(10.)
        .py(6.)
        .gap(6.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(project_tabs("changes-scope", "Changes scope", [
            (ChangesScope::WorkingTree, "scope-working-tree"), (ChangesScope::Branch, "scope-branch")
        ].map(|(scope, key)| (scope, key.into(), scope.label().into())), p.changes_scope, c,
            move |s: &mut S, scope| get_mut(s).set_changes_scope(tab_id, scope)));

    if !narrow && !p.changes_branch.is_empty() {
        let meta = match &p.changes_base_ref {
            Some(base) if p.changes_scope == ChangesScope::Branch => {
                format!("{} vs {}", p.changes_branch, base)
            }
            _ => p.changes_branch.clone(),
        };
        controls = controls.child(txt(meta.clone(), META, c.muted).truncate().help(meta).shrink().min_w(0.));
    }
    let mut actions = row().key("diff-viewer-actions").gap(2.).items_center();
    if let Some(path) = &p.selected_change {
        if !p.changes_files.iter().any(|file| file.path == *path && file.status == "deleted") {
            let path = path.clone();
            actions = actions.child(viewer_action("diff-open-file", "Open file", &ICON_FILE, false, c,
                move |s: &mut S, _| get_mut(s).open_change_file(tab_id, &path)));
        }
        actions = actions.child(reference_action("diff-reference", path, &p.project_title, c, get_mut));
        if let Some(diff) = &p.change_diff {
            let label = if p.wrap_lines { "Turn line wrap off" } else { "Turn line wrap on" };
            let diff = diff.clone();
            actions = actions
                .child(viewer_action("diff-toggle-wrap", label, &ICON_WRAP, p.wrap_lines, c,
                    move |s: &mut S, _| get_mut(s).toggle_wrap(tab_id)))
                .child(viewer_action("diff-copy", "Copy diff", &ICON_COPY, false, c,
                    move |_: &mut S, tx| tx.copy(diff.clone())));
        }
    }
    actions = actions.child(viewer_action("changes-refresh", "Refresh changes", &ICON_REFRESH, false, c,
        move |s: &mut S, _| get_mut(s).refresh_changes(tab_id)));
    controls = controls.child(el().grow(1.)).child(actions);

    let list_pane = changes_list_pane(tab_id, p, c, get_mut);
    let diff_pane = diff_viewer_pane(tab_id, p, c, narrow, get_mut);

    let content = if narrow {
        if p.selected_change.is_some() {
            diff_pane
        } else {
            list_pane
        }
    } else {
        row()
            .key("work-area-changes-split")
            .w_full()
            .grow(1.)
            .min_w(0.)
            .min_h(0.)
            .child(
                el().w(260.)
                    .h_full()
                    .min_h(0.)
                    .border_sides([0., 1., 0., 0.], c.edge_soft)
                    .child(list_pane),
            )
            .child(el().grow(1.).min_w(0.).h_full().min_h(0.).child(diff_pane))
    };

    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(controls)
        .child(el().w_full().grow(1.).min_w(0.).min_h(0.).child(content))
}

fn changes_list_pane<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut list = col()
        .key("changes-list")
        .w_full()
        .h_full()
        .min_h(0.)
        .px(6.)
        .py(6.)
        .gap(2.)
        .scroll(ScrollSpec::default());

    if p.changes_loading && p.changes_files.is_empty() {
        list = list.child(el().padding(12.).child(txt("Loading changes…", BODY, c.muted)));
    } else if let Some(err) = &p.changes_error {
        list = list.child(el().padding(12.).child(txt(err, BODY, c.status("Failed"))));
    } else if p.changes_files.is_empty() {
        list = list.child(el().padding(12.).child(txt("No changes found.", BODY, c.muted)));
    } else {
        for ch in &p.changes_files {
            let selected = p.selected_change.as_deref() == Some(ch.path.as_str());
            let (badge, badge_color) = match ch.status.as_str() {
                "added" => ("A", c.status("Finished")),
                "deleted" => ("D", c.status("Failed")),
                "renamed" | "copied" => ("R", c.action),
                "untracked" => ("U", c.waiting),
                "conflicted" => ("!", c.status("Failed")),
                _ => ("M", c.secondary),
            };
            let path = ch.path.clone();
            let mut item = row()
                .key(&format!("change-entry-{}", ch.path))
                .w_full()
                .min_h(32.)
                .px(8.)
                .gap(6.)
                .items_center()
                .radius(6.)
                .role("button")
                .label(&ch.path)
                .cursor(Cursor::Pointer)
                .focusable(true)
                .on_press(move |s: &mut S| get_mut(s).select_change(tab_id, &path))
                .child(
                    el().min_w(16.)
                        .center()
                        .child(txt(badge, BADGE, badge_color)),
                )
                .child(
                    txt(&ch.path, BODY, if selected { c.text } else { c.secondary })
                        .key(format!("change-path-{}", ch.path))
                        .truncate_middle()
                        .help(ch.path.clone())
                        .grow(1.)
                        .min_w(0.),
                );
            if let (Some(a), Some(d)) = (ch.additions, ch.deletions) {
                item = item.child(change_counts(a, d, c));
            }
            item = if selected {
                item.fill(c.active)
            } else {
                item.hover_fill(c.hover)
            };
            list = list.child(item);
        }
    }
    list
}

/// A file's added and removed line counts, green and red, kept whole beside a truncating path.
fn change_counts(additions: u64, deletions: u64, c: &ThemeColors) -> El {
    row()
        .gap(5.)
        .items_center()
        .child(txt(format!("+{additions}"), META, c.status("Finished")).single_line())
        .child(txt(format!("−{deletions}"), META, c.error).single_line())
}

fn diff_viewer_pane<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let Some(path) = &p.selected_change else {
        return el()
            .key("diff-viewer-empty")
            .w_full()
            .h_full()
            .center()
            .padding(24.)
            .child(txt("Select a changed file to inspect its diff.", BODY, c.muted));
    };

    let mut title = row()
        .key("diff-viewer-title")
        .w_full()
        .gap(6.)
        .items_center();
    if narrow {
        title = title.child(chip_button(
            "diff-back-to-list",
            "← Changes",
            false,
            c,
            move |s: &mut S| get_mut(s).clear_selected_change(tab_id),
        ));
    }
    title = title.child(
        txt(path, LABEL, c.text)
            .key("diff-viewer-path")
            .truncate_head()
            .help(path.clone())
            .grow(1.)
            .min_w(0.),
    );
    if let Some(file) = p.changes_files.iter().find(|file| file.path == *path)
        && let (Some(a), Some(d)) = (file.additions, file.deletions)
    {
        title = title.child(change_counts(a, d, c));
    }
    let header = col()
        .key("diff-viewer-header")
        .w_full()
        .px(10.)
        .py(6.)
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(title);

    let body = col()
        .key("diff-viewer-body")
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .padding(10.)
        .gap(1.);
    let mut body = if p.wrap_lines { body.scroll(ScrollSpec::default()) } else { body.scroll_xy() };

    if p.diff_loading {
        body = body.child(txt("Loading diff…", BODY, c.muted));
    } else if let Some(err) = &p.diff_error {
        body = body.child(txt(err, BODY, c.status("Failed")));
    } else if p.change_binary {
        body = body.child(txt("Binary file diff cannot be shown as text.", BODY, c.muted));
    } else if let Some(diff) = &p.change_diff {
        if diff.trim().is_empty() {
            body = body.child(txt("No textual diff for this file.", BODY, c.muted));
        } else {
            body = body.child(code::diff(path, diff, p.wrap_lines, "change-diff-lines", c));
        }
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(body)
}

fn changelog_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    _narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut header = row()
        .key("changelog-header")
        .w_full()
        .flex_wrap()
        .px(10.)
        .py(6.)
        .gap(6.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft);

    if p.changelogs.is_empty() {
        header = header.child(txt("Changelog", LABEL, c.text).grow(1.));
    } else {
        let title = p.selected_changelog.as_deref().unwrap_or("Choose changelog");
        header = header.child(chip_button("changelog-choose", title, p.changelog_picker_open, c,
            move |s: &mut S| get_mut(s).toggle_changelog_picker(tab_id))
            .label(format!("Changelog file: {title}")));
        header = header.child(el().grow(1.));
    }

    header = header.child(
        el().key("changelog-refresh")
            .size(24., 24.)
            .center()
            .radius(6.)
            .role("button")
            .label("Refresh changelog")
            .cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(c.hover)
            .on_press(move |s: &mut S| get_mut(s).load_changelogs(tab_id))
            .child(icon(&ICON_REFRESH, 12.5).color(c.muted)),
    );

    let choices = if p.changelog_picker_open {
        let mut choices = col().key("changelog-choices").w_full().max_h(184.).min_h(0.)
            .px(8.).py(4.).gap(2.).scroll(ScrollSpec::default());
        for path in &p.changelogs {
            let selected = p.selected_changelog.as_deref() == Some(path);
            let file = path.clone();
            choices = choices.child(chip_button(&format!("changelog-pick-{path}"), path, selected, c,
                move |s: &mut S| get_mut(s).select_changelog(tab_id, &file)));
        }
        choices
    } else {
        el()
    };
    let mut body = col()
        .key("changelog-body")
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .padding(14.)
        .gap(8.)
        .scroll(ScrollSpec::default());

    if p.changelogs_loading || p.changelog_loading {
        body = body.child(txt("Loading changelog…", BODY, c.muted));
    } else if let Some(err) = p.changelogs_error.as_ref().or(p.changelog_error.as_ref()) {
        body = body.child(txt(err, BODY, c.status("Failed")));
    } else if p.changelogs.is_empty() {
        body = body.child(txt(
            "No CHANGELOG.md or release notes file was found in this workspace.",
            BODY,
            c.muted,
        ));
    } else if let Some(file) = &p.changelog_content {
        let prose = rune_kit::MarkdownStyle::neutral(c.dark);
        let content = file.text.as_deref().unwrap_or("");
        body = body.child(
            rune_kit::Markdown::new(content)
                .wrap_anywhere(true).autolink(true)
                .selectable(true)
                .render(&prose)
                .w_full(),
        );
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(choices)
        .child(body)
}

fn record_view<S: 'static>(
    id: u64,
    record: &crate::work_area_record::RecordTab,
    wa: &WorkAreaState,
    c: &ThemeColors,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    use crate::work_area_record::Read;
    let data = &record.data;
    let ready = !record.busy();
    let mut actions = row().items_center().gap(6.).flex_wrap();
    if let Some(work) = data.key.strip_prefix("assignment:") {
        let work = work.to_owned();
        actions = actions.child(action_button(
            "record-activity",
            "Tot activity",
            true,
            false,
            c,
            move |s| get(s).record_activity(&work),
        ));
    }
    if let Some(project) = data
        .project_id
        .as_ref()
        .filter(|p| p.as_str() != "__workspace__")
    {
        let thread = data
            .workers
            .iter()
            .find(|w| w.project_id.as_ref() == Some(project) && w.environment_id.is_none())
            .map(|w| w.thread_id.clone());
        let project = project.clone();
        actions = actions.child(action_button(
            "record-changes",
            "Changes",
            true,
            false,
            c,
            move |s| get(s).record_changes(&project, thread.as_deref()),
        ));
    }
    if data.verify && wa.can_reconcile_work {
        actions = actions.child(action_button(
            "record-reconcile",
            "Reconcile",
            ready,
            false,
            c,
            move |s| get(s).read_record(id, Read::Reconcile),
        ));
    }
    if data.stop_run.is_some() && wa.can_stop_work {
        actions = actions.child(action_button(
            "record-stop",
            "Stop",
            ready,
            false,
            c,
            move |s| get(s).read_record(id, Read::Stop),
        ));
    }
    actions = actions.child(action_button(
        "record-refresh",
        "Refresh",
        ready,
        false,
        c,
        move |s| get(s).read_record(id, Read::Recent),
    ));
    let mut body = col()
        .key(format!("work-record-{id}"))
        .w_full()
        .h_full()
        .padding(16.)
        .gap(10.)
        .scroll(ScrollSpec::default())
        .child(txt(&data.title, TITLE, c.text))
        .child(txt(&data.status, META, c.muted))
        .child(actions);
    if let Some(err) = &record.error {
        body = body.child(txt(err, BODY, c.status("Failed")));
    }
    let style = rune_kit::MarkdownStyle::neutral(c.dark);
    for line in &data.rows {
        body = body.child(
            rune_kit::Markdown::new(line)
                .selectable(true)
                .render(&style)
                .w_full(),
        );
    }
    for (index, worker) in data.workers.iter().enumerate() {
        let worker = worker.clone();
        body = body.child(action_button(
            &format!("record-worker-{index}"),
            &format!("{} · {}", worker.title, worker.status),
            true,
            false,
            c,
            move |s| get(s).record_worker(worker.clone()),
        ));
    }
    if data.before.is_some() {
        body = body.child(action_button(
            "record-older",
            "Load earlier activity",
            ready,
            false,
            c,
            move |s| get(s).read_record(id, Read::Older),
        ));
    }
    for event in &data.events {
        body = body.child(
            col()
                .gap(2.)
                .child(txt(&event.title, BODY, c.text))
                .child(txt(
                    &[event.status.as_deref(), event.created_at.as_deref()]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" · "),
                    META,
                    c.muted,
                )),
        );
    }
    body
}

fn agent_view<S: 'static>(
    tab_id: u64,
    agent: &AgentTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let pid = agent.project_bot_id.clone();
    let tid = agent.thread_id.clone();
    let subtitle = match &agent.role {
        Some(role) => format!("{} · {} · {}", agent.project_name, role, agent.status),
        None => format!("{} · {}", agent.project_name, agent.status),
    };

    let header = row()
        .key("agent-tab-header")
        .w_full()
        .px(12.)
        .py(8.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(2.)
                .child(txt(&agent.title, LABEL, c.text).single_line())
                .child(txt(&subtitle, META, c.muted).single_line()),
        )
        .child(action_button(
            "agent-tab-refresh",
            if agent.loading { "Refreshing…" } else { "Refresh" },
            !agent.loading,
            false,
            c,
            move |s: &mut S| get_mut(s).load_agent_history(tab_id),
        ))
        .children((!pid.is_empty() && agent.environment.is_none()).then(|| action_button(
            "agent-tab-open-chat",
            if narrow { "Chat" } else { "Open in chat" },
            true,
            true,
            c,
            move |s: &mut S| get_mut(s).request_open_in_chat(pid.clone(), tid.clone()),
        )));

    let mut body = col()
        .key("agent-tab-transcript")
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .padding(14.)
        .gap(10.)
        .scroll(ScrollSpec::default());

    if let Some(err) = &agent.error {
        body = body.child(txt(err, BODY, c.status("Failed")).wrap().role("alert"));
    }
    if agent.loading && agent.messages.is_empty() {
        body = body.child(txt("Loading messages…", BODY, c.muted).role("status"));
    } else if agent.messages.is_empty() && agent.error.is_none() {
        body = body.child(txt("No messages yet", BODY, c.muted));
    } else {
        let prose = rune_kit::MarkdownStyle::neutral(c.dark);
        for (idx, msg) in agent.messages.iter().enumerate() {
            let speaker = if msg.role == "user" {
                "Request"
            } else {
                "Agent"
            };
            let card = col()
                .key(format!("agent-msg-{tab_id}/{}", crate::workspace_view::entry_key(msg, idx)))
                .w_full()
                .padding(10.)
                .gap(4.)
                .radius(8.)
                .fill(if msg.role == "user" { c.search } else { c.panel })
                .border(1., c.edge_soft)
                .child(txt(speaker, SECTION, c.muted))
                .child(
                    rune_kit::Markdown::new(&msg.text)
                        .wrap_anywhere(true).autolink(true)
                        .selectable(true)
                        .render(&prose)
                        .w_full(),
                );
            body = body.child(card);
        }
    }

    col()
        .key(&format!("agent-tab-{}", agent.thread_id))
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(body)
}

fn simulator_view<S: 'static>(
    tab_id: u64,
    sim: &SimulatorTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    if sim.remote.host.is_some() {
        return simulator::remote_simulator_view(tab_id, sim, c, get_mut);
    }
    let source_label = match sim.source {
        SimulatorSource::DeviceHub => "Host Device Hub",
        SimulatorSource::LocalMacOs => "Local Xcode Simulator",
        SimulatorSource::Unsupported => "Unavailable",
    };

    let header = row()
        .key("simulator-header")
        .w_full()
        .px(12.)
        .py(8.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(2.)
                .child(txt("Simulator", TITLE, c.text))
                .child(txt(source_label, META, c.muted)),
        )
        .child(action_button(
            "simulator-refresh",
            "Refresh",
            !sim.loading,
            false,
            c,
            move |s: &mut S| get_mut(s).load_simulator_inventory(tab_id),
        ));

    let mut body = col()
        .key("simulator-body")
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .padding(if narrow { 10. } else { 16. })
        .gap(12.)
        .scroll(ScrollSpec::default());

    if sim.loading && sim.devices.is_empty() {
        body = body.items_center().child(simulator::waiting(
            "simulator-checking", "iOS Simulator", "", "Checking simulator availability…", None, c,
        ));
    } else if sim.source == SimulatorSource::Unsupported {
        body = body.child(
            col()
                .key("simulator-unsupported")
                .w_full()
                .padding(14.)
                .gap(6.)
                .radius(10.)
                .fill(c.search)
                .border(1., c.edge_soft)
                .child(txt("Simulator is unavailable on this setup", LABEL, c.text))
                .child(txt(
                    sim.notice.as_deref().unwrap_or(
                        "Connect a Mac device host or run Tot on macOS with Xcode to use simulator actions.",
                    ),
                    BODY,
                    c.muted,
                )),
        );
    } else {
        if let Some(status) = &sim.action_status {
            body = body.child(txt(status, META, c.status("Finished")));
        }
        if let Some(err) = &sim.action_error {
            body = body.child(txt(err, META, c.status("Failed")));
        }

        let has_selected = sim.selected_device_id.is_some();
        let can_local_control = sim.source == SimulatorSource::LocalMacOs && has_selected && !sim.action_busy;
        let can_screenshot = has_selected && !sim.screenshot_loading;

        let actions = row()
            .key("simulator-actions")
            .w_full()
            .gap(6.)
            .items_center()
            .child(action_button(
                "sim-boot",
                "Boot",
                can_local_control,
                true,
                c,
                move |s: &mut S| get_mut(s).run_simulator_action(tab_id, SimulatorAction::Boot),
            ))
            .child(action_button(
                "sim-shutdown",
                "Shutdown",
                can_local_control,
                false,
                c,
                move |s: &mut S| get_mut(s).run_simulator_action(tab_id, SimulatorAction::Shutdown),
            ))
            .child(action_button(
                "sim-open-app",
                if narrow { "Open" } else { "Open Simulator" },
                sim.source == SimulatorSource::LocalMacOs && !sim.action_busy,
                false,
                c,
                move |s: &mut S| get_mut(s).run_simulator_action(tab_id, SimulatorAction::OpenApp),
            ))
            .child(action_button(
                "sim-screenshot",
                if sim.screenshot_loading {
                    "Capturing…"
                } else {
                    "Screenshot"
                },
                can_screenshot,
                false,
                c,
                move |s: &mut S| get_mut(s).capture_simulator_screenshot(tab_id),
            ));
        body = body.child(actions);

        if sim.devices.is_empty() {
            body = body.child(txt("No iOS simulators reported by this host.", BODY, c.muted));
        } else {
            let mut list = col().w_full().gap(4.).child(txt("Devices", SECTION, c.muted));
            for dev in &sim.devices {
                let did = crate::work_area::simulator_key(dev);
                let selected = sim.selected_device_id.as_deref() == Some(did.as_str());
                let meta = format!("{} · {}", dev.runtime, dev.state);
                let mut item = row()
                    .key(&format!("sim-device-{}", dev.id))
                    .w_full()
                    .min_h(38.)
                    .px(10.)
                    .py(6.)
                    .gap(8.)
                    .items_center()
                    .radius(8.)
                    .role("button")
                    .label(&dev.name)
                    .cursor(Cursor::Pointer)
                    .focusable(true)
                    .on_press(move |s: &mut S| get_mut(s).select_simulator_device(tab_id, &did))
                    .child(icon(&ICON_PHONE, 14.).color(if selected { c.action } else { c.secondary }))
                    .child(
                        col()
                            .grow(1.)
                            .min_w(0.)
                            .child(txt(&dev.name, LABEL, c.text).single_line())
                            .child(txt(&meta, META, c.muted).single_line()),
                    );
                item = if selected {
                    item.fill(c.active).border(1., c.edge_soft)
                } else {
                    item.hover_fill(c.hover)
                };
                list = list.child(item);
            }
            body = body.child(list);
        }

        if let Some(pixels) = &sim.screenshot {
            body = body.child(
                col()
                    .gap(6.)
                    .child(txt("Latest capture", SECTION, c.muted))
                    .child(
                        el().size(280., 500.)
                            .radius(10.)
                            .pixels_fit(pixels, rune::SurfaceFit::Fit),
                    ),
            );
        }
    }

    col()
        .key("simulator-surface")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(body)
}
